import type { Context, Hono } from 'hono';
import { canonicalJson, sha256, type Json } from '../../../modules/import-kit/src/d1/index';
import { assertNoCredentials } from '../../../modules/import-kit/src/provenance/credentials';
import { ReaderError } from '../../../modules/import-kit/src/readers/errors';
import { parseJson } from '../../../modules/import-kit/src/readers/json';
import { historyIdentityDigest } from '../../history/identity';
import { ApiError, id, now, requireRole } from '../../../platform/http';
import type { AppEnv } from '../../../platform/types';
import { importBody } from '../body';
import { requestContext } from './context';
import { accountSlug, identifier, requireInput, savedFiles, type SavedFile } from './files';
import { stableId } from './format';

interface PersonRow {
  entity: 'requester' | 'agent';
  sourceId: string;
  email: string;
  rawEmail: string;
  name: string;
  active: boolean;
  omittedFields: string[];
  location: {artifact:string; row:number};
}
interface NativePerson {id:string; email:string; name:string; active:number}
interface MemberChange {id:string; email:string; name:string; active:number; auditId:string}
const employeeRoles = '["employee"]';

function parseRoster(files: SavedFile[]) {
  const rows: PersonRow[] = [], artifacts: string[] = [];
  for (const {file,text,artifact} of savedFiles(files,30)) {
    const entity = file.format === 'requesters-json' ? 'requester' : file.format === 'agents-json' ? 'agent' : null;
    requireInput(entity, 'Supply saved Freshservice v2 requester or agent list JSON');
    const key = entity+'s';
    let raw: Record<string,Json>;
    try {
      raw = parseJson(text,{artifact:file.name}) as Record<string,Json>;
    } catch (error) {
      if (error instanceof ReaderError) throw new ApiError(422,'freshservice_input',`Invalid roster JSON in ${file.name} (${error.code})`);
      throw error;
    }
    try {
      assertNoCredentials(raw);
    } catch {
      throw new ApiError(422,'freshservice_input',`Roster credential check refused ${file.name}`);
    }
    requireInput(raw && Array.isArray(raw[key]) && Object.keys(raw).length === 1, `Saved response requires a ${key} array`);
    artifacts.push(artifact.sha256);
    const emailKey = entity === 'requester' ? 'primary_email' : 'email';
    for (const [index,item] of (raw[key] as Json[]).entries()) {
      requireInput(item && typeof item === 'object' && !Array.isArray(item), 'Saved person must be an object');
      const sourceId = identifier(item.id), rawEmail = typeof item[emailKey] === 'string' ? item[emailKey] as string : '';
      const name = [item.first_name,item.last_name].filter((value):value is string=>typeof value==='string').map(part=>part.trim()).filter(Boolean).join(' ');
      requireInput(typeof item.active === 'boolean', `Person ${sourceId} has no explicit Freshservice active flag`);
      rows.push({entity,sourceId,email:rawEmail.trim().toLowerCase(),rawEmail,name,active:item.active,
        omittedFields:Object.keys(item).filter(field=>!['id',emailKey,'first_name','last_name','active'].includes(field)).sort(),
        location:{artifact:file.name,row:index+1}});
    }
  }
  requireInput(rows.length > 0 && rows.length <= 500, 'Supply 1–500 Freshservice people rows per reviewed roster');
  return {rows,artifacts};
}
const append = (map:Map<string,Set<string>>,key:string,value:string) => {
  const matches = map.get(key) ?? new Set<string>();
  matches.add(value);
  map.set(key,matches);
};

async function reviewRoster(c:Context<AppEnv>,body:Record<string,unknown>) {
  const account = body.account;
  accountSlug(account);
  const {workspaceId,userId} = c.get('principal');
  const context = await requestContext(c,`freshservice-people:${workspaceId}:${account}`);
  const {rows,artifacts} = parseRoster(body.files as SavedFile[]);
  const db = c.env.DB, generatedId = (sourceId:string) => stableId('person',workspaceId,account,sourceId);
  const people = await db.prepare(`SELECT u.id,u.email,u.name,m.active FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.workspace_id=? AND (u.email IN (SELECT value FROM json_each(?)) OR u.id IN (SELECT value FROM json_each(?)))`)
    .bind(workspaceId,JSON.stringify(rows.map(row=>row.email)),JSON.stringify(rows.map(row=>generatedId(row.sourceId)))).all<NativePerson>();
  const byEmail = new Map(people.results.map(person=>[person.email.toLowerCase(),person]));
  const byId = new Map(people.results.map(person=>[person.id,person]));
  const links = (await db.prepare(`SELECT source_key,target_id FROM adoption_identity_map
    WHERE workspace_id=? AND source_id=? AND (source_key IN (SELECT value FROM json_each(?)) OR target_id IN (SELECT value FROM json_each(?)))`)
    .bind(workspaceId,context.namespace,JSON.stringify(rows.map(row=>generatedId(row.sourceId))),JSON.stringify(people.results.map(person=>person.id)))
    .all<{source_key:string;target_id:string}>()).results;
  const boundMember = new Map(links.map(link=>[link.source_key,link.target_id]));
  const boundSource = new Map(links.map(link=>[link.target_id,link.source_key]));
  const desiredLinks: {source:string;target:string}[] = [];
  let newLinks = false;
  const emails = new Map<string,Set<string>>(), identities = new Map<string,Set<string>>();
  for(const row of rows){
    append(emails,row.email,row.sourceId);
    append(identities,row.sourceId,canonicalJson([row.email,row.name,row.active]));
  }
  const tombstones = await db.prepare(`SELECT identity_hash digest FROM adoption_tombstones WHERE workspace_id=?
    UNION SELECT identity_hash FROM platform_identity_erasures WHERE workspace_id=?
    UNION SELECT digest FROM history_identity_tombstones WHERE workspace_id=?`).bind(workspaceId,workspaceId,workspaceId).all<{digest:string}>();
  const erasedUserIds = new Set((await db.prepare('SELECT user_id FROM platform_identity_erasures WHERE workspace_id=? AND user_id IS NOT NULL').bind(workspaceId).all<{user_id:string}>()).results.map(row=>row.user_id));
  const erased = new Set(tombstones.results.map(row=>row.digest));
  const historyDigests = [...erased].filter(digest=>digest.startsWith('h1:'));
  const claimed = new Set<string>(), changes: MemberChange[] = [], expected: NativePerson[] = [], digests = new Set<string>();
  const ticketIdentities:Record<string,string> = {};
  const entities = {requester:{input:0,carried:0,notCarried:0},agent:{input:0,carried:0,notCarried:0}};
  const losses:{entity:PersonRow['entity'];sourceId:string;location:PersonRow['location'];reason:string}[] = [];
  const omissions:{entity:PersonRow['entity'];sourceId:string;fields:string[]}[] = [];
  for(const row of rows){
    const {sourceId,email,rawEmail,name,active,entity,location} = row, memberId = generatedId(sourceId), key = `user:${sourceId}`;
    entities[entity].input++;
    let reason: string|undefined;
    const existing = byEmail.get(email);
    const values = [...new Set([key,email,rawEmail,memberId,...(existing?[existing.id]:[])])];
    const hashes = values.map(sha256);
    // Keyed history digests are needed only if this workspace has keyed tombstones.
    if(historyDigests.length) {
      hashes.push(...await Promise.all(values.map(value=>historyIdentityDigest(c.env,workspaceId,value))));
    }
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>320||!name||name.length>120) reason='Missing or invalid primary email or display name';
    else if(emails.get(email)!.size>1||identities.get(sourceId)!.size>1) reason='Conflicting Freshservice identities share an email or source ID';
    else if(claimed.has(sourceId)) reason='This Freshservice identity was already supplied with the same name, email and activity';
    else if(erasedUserIds.has(existing?.id ?? memberId)||hashes.some(hash=>erased.has(hash))) reason='This identity was erased in Linen';
    else if(byId.has(memberId)&&byId.get(memberId)!==existing) reason='The previously imported identity uses a different email';
    else if(boundMember.has(memberId) && boundMember.get(memberId)!==existing?.id) reason='Previously reviewed source identity has a different native member or email';
    else if(existing && ((boundSource.has(existing.id) && boundSource.get(existing.id)!==memberId) ||
      (/^fs_[a-f0-9]{40}$/.test(existing.id) && existing.id!==memberId))) reason='This member already belongs to a different imported identity';
    else if(existing && existing.name!==name && existing.id!==memberId && boundMember.get(memberId)!==existing.id) {
      reason='Email matches a current member but the name differs and there is no reviewed source identity';
    } else if(existing && existing.active!==Number(active)) reason='Existing Linen membership has different activity; owner reconciliation is required';
    if(reason){
      entities[entity].notCarried++;
      losses.push({entity,sourceId,location,reason});
      continue;
    }
    const target = existing?.id ?? memberId;
    desiredLinks.push({source:memberId,target});
    if (!boundMember.has(memberId)) newLinks = true;
    claimed.add(sourceId);
    entities[entity].carried++;
    const fields = [...row.omittedFields];
    if(existing && existing.name!==name) fields.push('first_name','last_name');
    if(fields.length) omissions.push({entity,sourceId,fields});
    if(active) ticketIdentities[key] = existing?.id ?? memberId;
    expected.push(existing ?? {id:memberId,email,name,active:Number(active)});
    if(!existing) changes.push({id:memberId,email,name,active:Number(active),auditId:id()});
    hashes.forEach(hash=>digests.add(hash));
  }
  const receipt = {entities,losses,omissions,ticketIdentities};
  // The resulting directory and exact source bytes are stable across a successful replay.
  const fingerprint = sha256(canonicalJson(['freshservice-roster-v1',account,workspaceId,userId,artifacts,expected,receipt]));
  return {context,receipt,fingerprint,changes,expected,digests,historyDigests,desiredLinks,newLinks};
}

export function registerFreshservicePeopleRoutes(app:Hono<AppEnv>) {
  const path = '/adoption/freshservice-imports/people';
  app.post(`${path}/dry-run`,async c=>{
    c.header('Cache-Control','private, no-store');
    requireRole(c,'owner');
    const {receipt,fingerprint,context} = await reviewRoster(c,await importBody(c.req.raw));
    const guard = context.authorization.predicate('plan',context.destination);
    if (!await c.env.DB.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.params??[]).first()) {
      throw new ApiError(403,'owner_required','Current owner session required');
    }
    return c.json({receipt,fingerprint});
  });
  app.post(path,async c=>{
    c.header('Cache-Control','private, no-store');
    requireRole(c,'owner');
    const body = await importBody(c.req.raw);
    requireInput(body.provisionMembers===true && body.acceptOmissions===true, 'Explicit owner approval of employee provisioning and the reported omissions is required');
    const {context,receipt,fingerprint,changes,expected,digests,historyDigests,desiredLinks,newLinks} = await reviewRoster(c,body);
    if(body.reviewedFingerprint!==fingerprint) throw new ApiError(409,'import_changed','Roster or Linen membership changed; review again');
    const db = c.env.DB, workspace = context.destination, actor = context.authorization.principalId;
    const guard = context.authorization.predicate('apply',workspace);
    const created = JSON.stringify(changes), desired = JSON.stringify(expected), time = now();
    const expectedDirectory = `NOT EXISTS(
      SELECT 1 FROM json_each(?) row WHERE NOT EXISTS (
        SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND u.id=json_extract(row.value,'$.id')
        AND u.email=json_extract(row.value,'$.email') AND u.name=json_extract(row.value,'$.name') AND m.active=json_extract(row.value,'$.active')
      )
    )`;
    const hashes = JSON.stringify([...digests]);
    const pairs = JSON.stringify(desiredLinks);
    const matchedLinks = `NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE NOT EXISTS(
      SELECT 1 FROM adoption_identity_map m WHERE m.workspace_id=? AND m.source_id=?
      AND m.source_key=json_extract(p.value,'$.source') AND m.target_id=json_extract(p.value,'$.target')))`;
    const authority = `(${guard.sql})
      AND NOT EXISTS(SELECT 1 FROM json_each(?) p JOIN adoption_identity_map m ON m.workspace_id=? AND m.source_id=?
        WHERE (m.source_key=json_extract(p.value,'$.source') AND m.target_id<>json_extract(p.value,'$.target'))
           OR (m.target_id=json_extract(p.value,'$.target') AND m.source_key<>json_extract(p.value,'$.source')))
      AND NOT EXISTS(SELECT 1 FROM adoption_tombstones WHERE workspace_id=? AND identity_hash IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS(SELECT 1 FROM platform_identity_erasures WHERE workspace_id=? AND (
        identity_hash IN (SELECT value FROM json_each(?)) OR user_id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
      ))
      AND NOT EXISTS(SELECT 1 FROM history_identity_tombstones WHERE workspace_id=? AND digest NOT IN (SELECT value FROM json_each(?)))`;
    const bindings = [...guard.params??[],pairs,workspace,context.namespace,workspace,hashes,workspace,hashes,desired,workspace,JSON.stringify(historyDigests)];
    const changed = () => new ApiError(409,'import_changed','Roster, owner authority or Linen membership changed; review again');
    if(!changes.length && !newLinks) {
      const current = await db.prepare(`SELECT 1 WHERE ${authority} AND ${expectedDirectory} AND ${matchedLinks}`).bind(...bindings,desired,workspace,pairs,workspace,context.namespace).first();
      if(!current) throw changed();
      return c.json({receipt,fingerprint,created:0});
    }
    // One transaction creates native users and memberships, checks the reviewed result,
    // and audits only new members. A subsequent invocation issues no auth proof or mail.
    try {
      await db.batch([
        db.prepare(`INSERT INTO platform_auth_guard SELECT CASE WHEN ${authority} THEN 1 ELSE 0 END`).bind(...bindings),
        db.prepare(`INSERT INTO users SELECT json_extract(value,'$.id'),json_extract(value,'$.email'),json_extract(value,'$.name'),'!email-link',? FROM json_each(?)`).bind(time,created),
        db.prepare(`INSERT INTO memberships SELECT ?,json_extract(value,'$.id'),?,json_extract(value,'$.active') FROM json_each(?)`).bind(workspace,employeeRoles,created),
        db.prepare(`INSERT INTO adoption_identity_map(workspace_id,source_id,source_key,target_id,kind,approved_by,created_at)
          SELECT ?,?,json_extract(value,'$.source'),json_extract(value,'$.target'),'principal',?,? FROM json_each(?) WHERE true
          ON CONFLICT(workspace_id,source_id,source_key) DO NOTHING`).bind(workspace,context.namespace,actor,time,pairs),
        db.prepare(`INSERT INTO platform_auth_guard SELECT CASE WHEN ${expectedDirectory} AND ${matchedLinks} THEN 1 ELSE 0 END`).bind(desired,workspace,pairs,workspace,context.namespace),
        db.prepare(`INSERT INTO audit_events SELECT json_extract(value,'$.auditId'),?,?,'member.created',json_extract(value,'$.id'),json_object('source','freshservice','roles',json(?),'active',json_extract(value,'$.active')),? FROM json_each(?)`).bind(workspace,actor,employeeRoles,time,created),
        db.prepare('DELETE FROM platform_auth_guard'),
      ]);
    } catch(error) {
      if(/CHECK constraint failed: ok=1|UNIQUE constraint failed: users\./.test(String(error))) {
        throw changed();
      }
      throw error;
    }
    return c.json({receipt,fingerprint,created:changes.length});
  });
}
