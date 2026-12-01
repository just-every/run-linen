import { Buffer } from 'node:buffer';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../platform/types';
import { ApiError, audit, requiredString } from '../../platform/http';
import { legacyIdentityContent } from '../history/redact';
import { importBody } from './body';
import { planD1Import, createD1ImportJob, readD1ImportJob, readD1ImportOriginals, resumeD1Import, undoD1Import, rollbackD1Import, type D1ImportContext, type ImportMapping } from '../../modules/import-kit/src/d1/index';
import { attachmentErasureValue, requireInput, type ImportInput, type ParsedExport } from './freshservice-import/format';
import { identityMatcher } from '../history/identity';
import { requestContext, jobContext, requireSavedImportOwner } from './freshservice-import/context';


type ParsedTickets = Pick<ParsedExport, 'source' | 'identities'> & Partial<Pick<ParsedExport, 'tickets'>>;
interface TicketImporter<Parsed extends ParsedTickets> {
  base: string;
  namespacePrefix: string;
  mappingVersion: string;
  parse: (input: ImportInput, destination: string) => Parsed;
  map: (parsed: Parsed, destination: string, namespace: string) => ImportMapping;
  preview?: (parsed: Parsed) => object;
  validatePlan?: (plan: Awaited<ReturnType<typeof planD1Import>>, context: D1ImportContext) => Promise<void>;
  inspectTextForErasure?: boolean;
}
async function review<Parsed extends ParsedTickets>(c:Context<AppEnv>, body:Record<string,unknown>, importer:TicketImporter<Parsed>) {
  const input = body.input as ImportInput, parsed = importer.parse(input,c.get('principal').workspaceId);
  const namespace = parsed.source.records[0].namespace, context = await requestContext(c,namespace);
  context.mappingVersion=importer.mappingVersion;
  const values=new Set<string>();
  const visit=(value:unknown):void=>{if(typeof value==='string'){values.add(value);values.add(value.trim().toLowerCase());}else if(value&&typeof value==='object')for(const [key,child]of Object.entries(value)){if(['requester_id','user_id'].includes(key))values.add(`user:${child}`);visit(child);}};
  parsed.source.records.forEach(record=>visit(record.payload));
  // Capture before matching so a new tombstone during review forces a retry.
  const tombstones=(await c.env.DB.prepare(`
    SELECT 'adoption' AS kind, identity_hash AS digest FROM adoption_tombstones WHERE workspace_id=?
    UNION ALL SELECT 'history', digest FROM history_identity_tombstones WHERE workspace_id=?
  `).bind(context.destination,context.destination).all<{kind:string;digest:string}>()).results;
  if(tombstones.length) {
    const matches=await identityMatcher(c.env,context.destination);
    const erased=()=>new ApiError(409,'identity_erased','Source includes an erased identity; supply a sanitized export');
    for(const ticket of parsed.tickets?.values() ?? []) {
      for(const file of ticket.attachments ?? []) {
        if(await matches(attachmentErasureValue(file.sha256))) throw new ApiError(409,'attachment_erased','A supplied attachment was withdrawn during erasure. Remove the file and review again.');
      }
    }
    for(const value of values)if(await matches(value))throw erased();
    if(importer.inspectTextForErasure) {
      let remaining=20_000;
      for(const record of parsed.source.records) {
        if(await legacyIdentityContent(record.payload, value => {
          if(--remaining<0)throw new ApiError(422,'import_erasure_review_limit','Split the export into smaller files for the erased-identity check');
          return matches(value);
        }))throw erased();
      }
    }
  }
  const adoptionDigests=JSON.stringify(tombstones.filter(row=>row.kind==='adoption').map(row=>row.digest));
  const historyDigests=JSON.stringify(tombstones.filter(row=>row.kind==='history').map(row=>row.digest));
  const priorPredicate=context.authorization.predicate;
  context.authorization.predicate=(action,destination)=>{const prior=priorPredicate(action,destination);return {sql:`(${prior.sql}) AND NOT EXISTS(SELECT 1 FROM adoption_tombstones WHERE workspace_id=? AND identity_hash NOT IN (SELECT value FROM json_each(?))) AND NOT EXISTS(SELECT 1 FROM history_identity_tombstones WHERE workspace_id=? AND digest NOT IN (SELECT value FROM json_each(?)))`,params:[...prior.params??[],destination,adoptionDigests,destination,historyDigests]};};
  // Identity review grants record visibility only, never a membership or provider right.
  for (const userId of Object.values(parsed.identities)) requireInput(await c.env.DB.prepare('SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=? AND active=1').bind(context.destination,userId).first(), 'Identity mapping must name a current member of this workspace');
  const plan = await planD1Import(parsed.source,importer.map(parsed,context.destination,namespace),context);
  await importer.validatePlan?.(plan,context);
  return {plan,context,preview:importer.preview?.(parsed),freshserviceTickets:importer.namespacePrefix==='freshservice'?parsed.tickets:undefined};
}
function report(plan: Awaited<ReturnType<typeof planD1Import>>, freshserviceTickets?: ParsedExport['tickets']) {
  const records = plan.entries.map(entry => {
    const sourceId = entry.source.sourceId;
    const attachments = entry.effects.length ? freshserviceTickets?.get(sourceId)?.attachments ?? [] : [];
    return {sourceId, targets:entry.effects.map(e=>({kind:e.targetKind,id:e.targetId})), omissions:entry.unmapped, rejection:entry.rejection,
      ...(freshserviceTickets ? {attachments:attachments.map(({base64,...metadata}) => metadata)} : {}) };
  });
  return {fingerprint:plan.fingerprint, counts:{...plan.counts,
    ...(freshserviceTickets ? {attachments:records.reduce((count, record) => count + (record.attachments?.length ?? 0), 0)} : {})},
    diagnostics:plan.diagnostics, artifacts:plan.source.artifacts.map(({original,...metadata})=>({...metadata,status:original?.status})), records};
}
export async function listSavedImports(context: D1ImportContext, prefix: string, version: string) {
  const guard = context.authorization.predicate('read', context.destination);
  const rows = await context.storage.database.prepare(`SELECT id, state, checkpoint, total,
      substr(namespace, length(?) + 1) AS account FROM ik_jobs
      WHERE destination=? AND principal_id=? AND namespace LIKE ? AND mapping_version=? AND (${guard.sql})
      ORDER BY state IN ('queued','applying','failed') DESC, rowid DESC LIMIT 100`)
    .bind(prefix + ':' + context.destination + ':', context.destination, context.authorization.principalId,
      prefix + ':%', version, ...guard.params ?? []).all();
  return { jobs: rows.results };
}

/** Mount behind Linen authenticated/CSRF middleware, alongside native adoption. */
export function registerSavedTicketImportRoutes<Parsed extends ParsedTickets, Alternate extends ParsedTickets>(
  parent:Hono<AppEnv>,
  importer:TicketImporter<Parsed>,
  alternate?:TicketImporter<Alternate> & {matches:(input:unknown)=>boolean},
) {
  const app=new Hono<AppEnv>();
  const base=importer.base;
  const versions = alternate ? [importer.mappingVersion,alternate.mappingVersion] : [importer.mappingVersion];
  const contextForJob = (c:Context<AppEnv>, id:string) => jobContext(c,id,importer.namespacePrefix,versions);
  const reviewRequest = (c:Context<AppEnv>, body:Record<string,unknown>) =>
    alternate?.matches(body.input) ? review(c,body,alternate) : review(c,body,importer);
  app.use('*',async(c,next)=>{c.header('Cache-Control','private, no-store');await next();});
  app.onError((error,c)=>{
    if(error instanceof ApiError)return c.json({error:{code:error.code,message:error.message}},error.status as 400);
    const message=error instanceof Error?error.message:'';
    const code=/^[A-Z][A-Z0-9_]+$/.test(message)?message:message.includes('IMPORT_ATOMIC_GUARD')?'IMPORT_ATOMIC_GUARD':'freshservice_import_failed';
    return c.json({error:{code,message:'Import refused; refresh the review or resolve the recorded conflict'}},code==='freshservice_import_failed'?422:409);
  });
  if (!alternate) app.get(base, async c => c.json(await listSavedImports(await requestContext(c, importer.namespacePrefix), importer.namespacePrefix, importer.mappingVersion)));
  app.post(`${base}/dry-run`,async c=>{
    requireSavedImportOwner(c);
    const {plan,preview,freshserviceTickets}=await reviewRequest(c,await importBody(c.req.raw));
    return c.json({...report(plan,freshserviceTickets),...preview});
  });
  app.post(base,async c=>{
    requireSavedImportOwner(c);
    const body=await importBody(c.req.raw),{plan,context}=await reviewRequest(c,body);
    requireInput(body.acceptOmissions===true,'Review and explicitly accept the listed omissions');
    return c.json(await createD1ImportJob(plan,{...context,reviewedFingerprint:requiredString(body.reviewedFingerprint,'reviewedFingerprint'),operationKey:requiredString(body.operationKey,'operationKey',100)}),201);
  });
  app.get(`${base}/:id`,async c=>{
    const context=await contextForJob(c,c.req.param('id')),job=await readD1ImportJob(c.req.param('id'),context);
    const journal=(await c.env.DB.prepare('SELECT action,position,end_position,fence FROM ik_batches WHERE job_id=? ORDER BY fence,position').bind(job.id).all()).results;
    const current=await readD1ImportJob(job.id,context);
    if(current.fence!==job.fence)throw new ApiError(409,'import_changed','The import moved on while you were reading it. Reload and try again');
    return c.json({...job,journal});
  });
  for(const command of ['apply','resume','undo','rollback'] as const) app.post(`${base}/:id/${command}`,async c=>{
    const context=await contextForJob(c,c.req.param('id'));
    const operation=command==='undo'?undoD1Import:command==='rollback'?rollbackD1Import:resumeD1Import;
    return c.json(await operation(c.req.param('id'),context));
  });
  app.get(`${base}/:id/history`,async c=>{
    const context=await contextForJob(c,c.req.param('id')); await readD1ImportJob(c.req.param('id'),context);
    const records=(await c.env.DB.prepare('SELECT record_json FROM ik_provenance WHERE job_id=? AND destination=? ORDER BY ordinal,effect_ordinal').bind(c.req.param('id'),context.destination).all<{record_json:string}>()).results.map(row=>JSON.parse(row.record_json));
    await audit(c,'adoption.saved-ticket.history.read',c.req.param('id'));
    await readD1ImportJob(c.req.param('id'),context); return c.json({records});
  });
  app.get(`${base}/:id/artifacts`,async c=>{const originals=await readD1ImportOriginals(c.req.param('id'),await contextForJob(c,c.req.param('id')));return c.json({artifacts:originals.map(({original,...item})=>({...item,status:original.status}))});});
  app.get(`${base}/:id/artifacts/:ordinal`,async c=>{
    const jobId=c.req.param('id'),context=await contextForJob(c,jobId);
    const originals=await readD1ImportOriginals(jobId,context),ordinal=Number(c.req.param('ordinal'));
    const artifact=Number.isSafeInteger(ordinal)&&ordinal>=0?originals[ordinal]:undefined;
    if(!artifact)throw new ApiError(404,'not_found','Artifact not found');
    if(artifact.original.status!=='retained')throw new ApiError(410,'artifact_unavailable','The original file was not supplied, or was removed when someone’s data was erased');
    await audit(c,'adoption.saved-ticket.artifact.download',jobId,{ordinal});
    await readD1ImportJob(jobId,context);
    return new Response(Buffer.from(artifact.original.base64,'base64'),{headers:{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  });
  parent.route('/',app);
}
