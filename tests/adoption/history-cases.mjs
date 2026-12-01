import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** Actual native archive download/upload and replay, with original audit values
 * supplied exclusively by public classification/custom-field commands. */
export async function historyArchiveChecks(ok,request,auth,owner) {
  const password='synthetic-linen-13000';
  const actor=await ok('/members','POST',{email:'synthetic-linen-13001@example.test',name:'Alice',password,roles:['operator']},owner,201);
  const actorAuth=await auth(await request('/login','POST',{email:'synthetic-linen-13001@example.test',password}));
  const subject=await ok('/members','POST',{email:'synthetic-linen-13002@example.test',name:'Bob',password,roles:['employee']},owner,201);
  const subjectAuth=await auth(await request('/login','POST',{email:'synthetic-linen-13002@example.test',password}));
  const sourceOwner=(await ok('/session','GET',undefined,owner)).principal.userId;
  const service=await ok('/services','POST',{
    name:'Archive test service',description:'Order entry',businessImpact:'Orders stop',source:'owner',observedAt:new Date().toISOString(),
  },owner,201);
  const incident=await ok('/incidents','POST',{
    title:'Archive test incident',serviceId:service.id,impact:'Orders blocked',cohorts:['sales'],major:true,
  },owner,201);
  const handoffPath='/incidents/'+incident.id+'/command-handoff';
  const assigned=await ok(handoffPath,'POST',{revision:incident.revision,commanderId:actor.id},owner);
  const transferred=await ok(handoffPath,'POST',{revision:assigned.revision,commanderId:sourceOwner},actorAuth);
  await ok('/services/process-due','POST',{},owner);

  const work=await ok('/work','POST',{title:'synthetic-linen-13003',body:'synthetic-linen-13004',kind:'incident',deduplicationKey:'synthetic-linen-13005'},subjectAuth,201);
  for(const priority of ['P3','P2']){
    const c=await ok('/work/'+work.id+'/classification','GET',undefined,actorAuth);
    await ok('/work/'+work.id+'/classification/override','POST',{revision:c.revision,workRevision:c.workRevision,type:'incident',category:'hardware',subcategory:'laptop',impact:'low',urgency:'medium',priority,reason:'synthetic-linen-13006'},actorAuth);
  }
  const field=await ok('/desk-fields','POST',{name:'Personal diagnostic',type:'text',kinds:['incident'],requiredOn:[]},owner,201);
  await ok('/work/'+work.id+'/fields','POST',{fieldId:field.id,value:'synthetic-linen-13007 private archive history'},actorAuth);
  const original=(await ok('/work/'+work.id+'/activity','GET',undefined,owner)).items;
  const priority=original.find(e=>e.changes.some(c=>c.field==='priority'&&c.before==='P3'&&c.after==='P2'));
  assert.ok(priority,'original priority event exists before archive');
  const exported=await ok('/exports','POST',{idempotencyKey:'synthetic-linen-13008'},owner,201);
  let manifest;
  for(let n=0;n<200;n++){const progress=await ok('/exports/'+exported.id+'/advance','POST',{},owner);if(progress.state==='ready'){manifest=progress;break;}}
  assert.ok(manifest,'native export reaches ready');
  const chunks=[];
  for(const chunk of manifest.chunks){const r=await request('/exports/'+exported.id+'/chunks/'+chunk.ordinal,'GET',undefined,owner);assert.equal(r.status,200);chunks.push({chunk,bytes:Buffer.from(await r.arrayBuffer())});}
  const receipt=await ok('/adoption/erase','POST',{identity:actor.id},owner);
  assert.ok(receipt.historyCounts&&Object.values(receipt.historyCounts).every(Number.isInteger),'public erasure receipt is count-only');
  const unavailable=await request('/exports/'+exported.id+'/chunks/'+manifest.chunks[0].ordinal,'GET',undefined,owner);
  assert.equal(unavailable.status,409,'old downloadable archive is invalidated');
  const after=(await ok('/work/'+work.id+'/activity','GET',undefined,owner)).items;
  const retained=after.find(e=>e.id===priority.id);
  assert.ok(retained.changes.some(c=>c.field==='priority'&&c.before==='P3'&&c.after==='P2'));
  assert.equal(retained.actor,'Erased person');
  const incidentHistory=(await ok('/service-history/'+incident.id,'GET',undefined,owner)).items;
  const command=incidentHistory.filter(event=>event.action==='incident-command-handed-off').at(-1);
  assert.equal(command.actor,'Erased person');
  assert.deepEqual(command.changes.find(change=>change.field==='commander'),{field:'commander',before:'Erased person',after:sourceOwner});
  assert.equal(command.changes.find(change=>change.field==='commandAssignedAt').after,transferred.data.commandAssignedAt);
  const imported=await ok('/imports','POST',{manifest,idempotencyKey:'synthetic-linen-13009'},owner,201);
  for(const {chunk,bytes} of chunks)await ok('/imports/'+imported.id+'/chunks/'+chunk.ordinal,'PUT',bytes,owner,200,true);
  const refused=await request('/imports/'+imported.id+'/dry-run','POST',{},owner);
  assert.equal(refused.status,409,'A pre-erasure snapshot is refused before normalization, even for typed history');
  assert.equal((await refused.json()).error.code,'erasure_invalidated_snapshot');
  assert.equal((await request('/imports/'+imported.id+'/resume','POST',{acceptSemanticLoss:true},owner)).status,409,'Semantic-loss consent cannot override an erased snapshot');
  async function archive(auth,key){
    const run=await ok('/exports','POST',{idempotencyKey:key},auth,201);let manifest;
    for(let n=0;n<200;n++){const r=await ok('/exports/'+run.id+'/advance','POST',{},auth);if(r.state==='ready'){manifest=r;break;}}
    assert.ok(manifest);const chunks=[],records=[];
    for(const chunk of manifest.chunks){const response=await request('/exports/'+run.id+'/chunks/'+chunk.ordinal,'GET',undefined,auth);assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer());chunks.push({chunk,bytes});if(chunk.kind==='records')records.push(...JSON.parse(bytes));}
    return {manifest,chunks,records};
  }
  const untypedBytes=Buffer.from(JSON.stringify([{table:'unmapped_incumbent_status',key:'synthetic-linen-13013',row:{id:'synthetic-linen-13013',opaque:JSON.stringify({nested:[actor.id]})}}]));
  const untypedManifest={...manifest,tables:{unmapped_incumbent_status:1},chunks:[{ordinal:100,kind:'records',count:1,size:untypedBytes.length,sha256:createHash('sha256').update(untypedBytes).digest('hex')}]};
  const untyped=await ok('/imports','POST',{manifest:untypedManifest,idempotencyKey:'synthetic-linen-13014'},owner,201);
  await ok('/imports/'+untyped.id+'/chunks/100','PUT',untypedBytes,owner,200,true);
  assert.equal((await request('/imports/'+untyped.id+'/dry-run','POST',{},owner)).status,409,'Unknown nested content has no tombstone exemption');
  const fresh=await archive(owner,'synthetic-linen-13010');
  const serialized=JSON.stringify(fresh.records);
  assert.ok(!serialized.includes(actor.id)&&!serialized.includes('synthetic-linen-13001@example.test')&&!serialized.includes('synthetic-linen-13007'),'Fresh archive removes erased identity and personal history');
  const archivedEvent=fresh.records.find(r=>r.table==='audit_events'&&r.row.id===priority.id);
  assert.ok(archivedEvent);const envelope=JSON.parse(archivedEvent.row.detail_json);
  assert.ok(envelope.changes.some(c=>c.field==='priority'&&c.before==='P3'&&c.after==='P2'),'Typed priority survives fresh export');
  assert.match(archivedEvent.row.actor_id,/^erased-a1-/,'Actor keeps an opaque archive identity');
  assert.ok(fresh.records.filter(r=>['adoption_tombstones','work_erasure','platform_identity_erasures'].includes(r.table)).every(r=>String(r.row.identity_hash??r.row.person_id).startsWith('ak1:')),'Archive removal markers carry keyed digests only');
  const tenant=await ok('/fixtures/tenant','POST',{},owner),destination=await auth(await request('/login','POST',{email:tenant.email,password:'destination secure password'}));
  let restored=await ok('/imports','POST',{manifest:fresh.manifest,idempotencyKey:'synthetic-linen-13011'},destination,201);
  for(const {chunk,bytes}of fresh.chunks)await ok('/imports/'+restored.id+'/chunks/'+chunk.ordinal,'PUT',bytes,destination,200,true);
  const report=await ok('/imports/'+restored.id+'/dry-run','POST',{},destination);assert.equal(report.unresolvedReferences,0,JSON.stringify(report));
  const destOwner=(await ok('/session','GET',undefined,destination)).principal.userId;
  assert.equal((await request('/imports/'+restored.id+'/identities','POST',{sourceUserId:archivedEvent.row.actor_id,targetUserId:destOwner},destination)).status,409,'An erased archive alias cannot bind a current account');
  // Pause the actual stage write at the D1 edge, erase its explicitly mapped
  // destination identity through the public route, then let that write proceed.
  const raceTenant=await ok('/fixtures/tenant','POST',{},owner),raceAuth=await auth(await request('/login','POST',{email:raceTenant.email,password:'destination secure password'}));
  const racePerson=await ok('/members','POST',{email:'synthetic-linen-13018@example.test',name:'Concurrent removal',password,roles:['employee']},raceAuth,201);
  const raced=await ok('/imports','POST',{manifest:fresh.manifest,idempotencyKey:'synthetic-linen-13019'},raceAuth,201);
  for(const {chunk,bytes}of fresh.chunks)await ok('/imports/'+raced.id+'/chunks/'+chunk.ordinal,'PUT',bytes,raceAuth,200,true);
  await ok('/imports/'+raced.id+'/identities','POST',{sourceUserId:subject.id,targetUserId:racePerson.id},raceAuth);
  await ok('/imports/'+raced.id+'/dry-run','POST',{},raceAuth);
  const raceKey='synthetic-linen-13020';
  let completed;
  const applying=(async()=>{
    for(let n=0;n<200;n++){
      const response=await request('/imports/'+raced.id+'/resume','POST',{acceptSemanticLoss:true},{...raceAuth,extraHeaders:{'X-Test-Archive-Commit':raceKey}});
      if(response.status!==200||(await response.clone().json()).state!=='applying')return response;
    }
    throw Error('Concurrent-erasure import did not reach its work record');
  })().then(response=>{completed=response;return response;});
  let arrived=false;
  try{
    for(let n=0;n<1000&&!completed;n++){if((await ok('/fixtures/archive-race/'+raceKey+'/arrived','GET',undefined,raceAuth)).arrived){arrived=true;break;}await new Promise(resolve=>setTimeout(resolve,10));}
    assert.ok(arrived,'Import reaches its real private-work history write: '+(completed?await completed.clone().text():'still pending'));
    await ok('/adoption/erase','POST',{identity:racePerson.id},raceAuth);
  }finally{await ok('/fixtures/archive-race/'+raceKey+'/release','POST',{},raceAuth);}
  const rejected=await applying;
  let raceCursor='';
  do{
    const raceRecords=await ok('/imports/'+raced.id+'/records?cursor='+encodeURIComponent(raceCursor),'GET',undefined,raceAuth);
    assert.ok(!JSON.stringify(raceRecords.data).includes('synthetic-linen-13004'),'A held import cannot restore private source content after erasure');
    raceCursor=raceRecords.cursor;
  }while(raceCursor);
  assert.equal(rejected.status,409,'An erasure concurrent with a stage write atomically refuses that write');
  const late=await ok('/members','POST',{email:'synthetic-linen-13015@example.test',name:'Late removal',password,roles:['employee']},destination,201);
  await ok('/adoption/erase','POST',{identity:late.id},destination);
  assert.equal((await request('/imports/'+restored.id+'/resume','POST',{acceptSemanticLoss:true},destination)).status,409,'An erasure after dry run fences apply');
  assert.equal((await request('/imports/'+restored.id+'/dry-run','POST',{},destination)).status,409,'An invalidated archive cannot be silently reused');
  restored=await ok('/imports','POST',{manifest:fresh.manifest,idempotencyKey:'synthetic-linen-13017'},destination,201);
  for(const {chunk,bytes}of fresh.chunks)await ok('/imports/'+restored.id+'/chunks/'+chunk.ordinal,'PUT',bytes,destination,200,true);
  await ok('/imports/'+restored.id+'/identities','POST',{sourceUserId:sourceOwner,targetUserId:destOwner},destination);
  const dryRun=await ok('/imports/'+restored.id+'/dry-run','POST',{},destination);
  assert.ok(dryRun.counts.svc_outbox > 0 && dryRun.historyOnly > 0,'Dry run reports the archived outbox');

  for(let n=0;n<200;n++){
    const r=await ok('/imports/'+restored.id+'/resume','POST',{acceptSemanticLoss:true},destination);
    if(r.state==='restored'||r.state==='history_only'&&!r.processedChunks){
      assert.ok(r.target.some(entry=>entry.table_name==='svc_outbox'&&entry.state==='history_only'&&entry.count===dryRun.counts.svc_outbox));
      break;
    }
    assert.notEqual(n,199);
  }
  const domain=await ok('/fixtures/records','GET',undefined,destination);assert.equal(domain.grants,0,'Fresh import stays inert');
  assert.ok(domain.work.some(r=>r.title==='synthetic-linen-13003'),'Business work survives with its history');
  const restoredIncident=(await ok('/incidents','GET',undefined,destination)).items.find(record=>record.data.title===incident.data.title);
  assert.ok(restoredIncident,'Incident survives workspace restore');
  for(const field of ['nextUpdateAt','commandAssignedAt','cadenceMs'])
    assert.equal(restoredIncident.data[field],transferred.data[field],field+' survives workspace restore');
  assert.equal(restoredIncident.data.commander,destOwner);
  assert.equal(restoredIncident.data.adoption.historical,true);
  const restoredHistory=(await ok('/service-history/'+restoredIncident.id,'GET',undefined,destination)).items;
  const restoredCommand=restoredHistory.filter(event=>event.action==='incident-command-handed-off').at(-1);
  assert.equal(restoredCommand.at,command.at);
  assert.deepEqual(restoredCommand.changes.find(change=>change.field==='commander'),{field:'commander',before:'Erased person',after:destOwner});
  assert.equal((await request('/incidents/'+restoredIncident.id+'/command-handoff','POST',{revision:restoredIncident.revision,commanderId:destOwner},destination)).status,409);
  await ok('/services/process-due','POST',{},destination);
  assert.ok(!(await ok('/service-notifications','GET',undefined,destination)).items.some(item=>item.record_id===restoredIncident.id),
    'Archived incidents and reminders stay inert');
  const staleForeign=await ok('/imports','POST',{manifest,idempotencyKey:'synthetic-linen-13016'},destination,201);
  for(const {chunk,bytes}of chunks)await ok('/imports/'+staleForeign.id+'/chunks/'+chunk.ordinal,'PUT',bytes,destination,200,true);
  assert.equal((await request('/imports/'+staleForeign.id+'/dry-run','POST',{},destination)).status,409,'A later source import cannot discard its carried removal markers');
  const second=await archive(destination,'synthetic-linen-13012'),secondBytes=JSON.stringify(second.records);
  assert.ok(secondBytes.includes(archivedEvent.row.actor_id),'Second generation preserves the original opaque actor');
  assert.ok(!secondBytes.includes(actor.id)&&!secondBytes.includes('synthetic-linen-13007'),'Second generation never reconstructs erased content');
  const replayed=(await ok('/work/'+work.id+'/activity','GET',undefined,owner)).items;
  assert.deepEqual(replayed.find(e=>e.id===priority.id),retained,'replay preserves the original retained entry and erasure date');
  const privateValue='synthetic-linen-13007 private archive history';
  const search=await ok('/search?q='+encodeURIComponent(privateValue),'GET',undefined,owner);
  assert.equal(search.total,0,'replay does not re-index cleared values');
  const fuzzy=await ok('/search?q=synthetic-linen-13007','GET',undefined,owner);
  assert.ok(!JSON.stringify(fuzzy.items).includes(privateValue),'unrelated typo matches contain no cleared source value');
  console.log('PASS DESK-017 native archive: original history, actor erasure, approved priority retention, count receipt, old archive invalidation and old snapshot refusal and fresh keyed/aliased two-generation restore without resurrection');
}

export async function satisfactionArchiveChecks({ ok, request, auth, owner, database }) {
  const newTenant = async () => {
    const { email } = await ok('/fixtures/tenant', 'POST', {}, owner);
    return auth(await request('/login', 'POST', { email, password: 'destination secure password' }));
  };
  const source = await newTenant();
  const destination = await newTenant();
  const { principal } = await ok('/session', 'GET', undefined, source);
  const email = 'satisfaction-archive-requester@example.test';
  const password = 'synthetic survey archive password';
  const member = await ok('/members', 'POST', { email, password, name: 'Survey requester', roles: ['employee'] }, source, 201);
  const agent = await ok('/members', 'POST', {
    email: 'satisfaction-archive-agent@example.test', password, name: 'Survey agent', roles: ['operator'],
  }, source, 201);
  const requester = await auth(await request('/login', 'POST', { email, password }));
  const group = await ok('/work-groups', 'POST', { name: 'Archive survey team' }, source, 201);
  await ok(`/work-groups/${group.id}/members`, 'POST', { userId: agent.id }, source);
  const work = await ok('/work', 'POST', {
    title: 'Repair my display', body: 'The display went blank', deduplicationKey: 'survey-archive-request',
  }, requester, 201);
  const path = '/work/' + work.id;
  const grouped = await ok(path + '/group', 'POST', { revision: work.revision, groupId: group.id, assigneeId: agent.id }, source);
  await ok(path + '/commands', 'POST', { revision: grouped.revision, command: 'close', reason: 'The display works again' }, source);
  const comment = 'Survey agent fixed the display the same day.';
  await ok(path + '/satisfaction', 'POST', { rating: 'satisfied', comment }, requester, 201);

  const emptyReport = { byGroup: [], byAgent: [], recentComments: [] };
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, destination), emptyReport);
  assert.equal((await request(path, 'GET', undefined, destination)).status, 404);
  assert.equal((await request(path + '/satisfaction', 'POST', { rating: 'dissatisfied' }, destination)).status, 404);
  const report = await ok('/reports/satisfaction', 'GET', undefined, source);
  assert.deepEqual(report.recentComments, [{ rating: 'satisfied', comment }]);
  assert.deepEqual(report.byAgent.map(row => row.responses), [1]);
  const db = await database();
  assert.deepEqual(await db.prepare(`SELECT actor_id,detail_json FROM audit_events
    WHERE workspace_id=? AND action='report.satisfaction_read'`).bind(principal.workspaceId).first(),
  { actor_id: principal.userId, detail_json: '{}' });

  const started = await ok('/exports', 'POST', { idempotencyKey: 'survey-archive-export' }, source, 201);
  let manifest;
  for (let attempt = 0; attempt < 30 && !manifest; attempt++) {
    const result = await ok(`/exports/${started.id}/advance`, 'POST', {}, source);
    if (result.state === 'ready') manifest = result;
  }
  assert.equal(manifest?.tables.work_satisfaction_surveys, 1);
  const transfer = await ok('/imports', 'POST', { manifest, idempotencyKey: 'survey-archive-import' }, destination, 201);
  let exported;
  for (const chunk of manifest.chunks) {
    const response = await request(`/exports/${started.id}/chunks/${chunk.ordinal}`, 'GET', undefined, source);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (chunk.kind === 'records')
      exported ??= JSON.parse(bytes).find(record => record.table === 'work_satisfaction_surveys')?.row;
    await ok(`/imports/${transfer.id}/chunks/${chunk.ordinal}`, 'PUT', bytes, destination, 200, true);
  }
  const invitation = await db.prepare('SELECT * FROM work_satisfaction_surveys WHERE workspace_id=? AND work_id=?')
    .bind(principal.workspaceId, work.id).first();
  assert.deepEqual(exported, invitation, 'The export carries every field of the submitted invitation');
  const dryRun = await ok(`/imports/${transfer.id}/dry-run`, 'POST', {}, destination);
  assert.equal(dryRun.historyOnlyByTable.work_satisfaction_surveys, 1);
  assert.equal(dryRun.unresolvedReferences, 0);
  const refused = await request(`/imports/${transfer.id}/apply`, 'POST', {}, destination);
  assert.equal(refused.status, 409);
  let imported;
  for (let attempt = 0; attempt < 30; attempt++) {
    imported = await ok(`/imports/${transfer.id}/resume`, 'POST', { acceptSemanticLoss: true }, destination);
    if (imported.state !== 'applying') break;
  }
  assert.equal(imported.state, 'restored', JSON.stringify(imported));
  assert.ok(imported.target.some(row => row.table_name === 'work_satisfaction_surveys' && row.state === 'history_only' && row.count === 1));
  const history = await ok(`/imports/${transfer.id}/records`, 'GET', undefined, destination);
  assert.deepEqual(JSON.parse(history.data.find(row => row.table_name === 'work_satisfaction_surveys').row_json), exported);
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, destination), emptyReport);

  assert.equal((await ok('/adoption/erase', 'POST', { identity: agent.id }, source)).state, 'completed');
  const afterAgentErasure = await ok('/reports/satisfaction', 'GET', undefined, source);
  assert.deepEqual(afterAgentErasure.recentComments, []);
  assert.deepEqual(afterAgentErasure.byAgent.map(({ id, invitations, responses }) => ({ id, invitations, responses })),
    [{ id: null, invitations: 1, responses: 1 }]);
  assert.equal((await ok('/adoption/erase', 'POST', { identity: member.id }, source)).state, 'completed');
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, source), emptyReport);
  assert.equal(await db.prepare('SELECT 1 FROM work_satisfaction_surveys WHERE workspace_id=? AND work_id=?')
    .bind(principal.workspaceId, work.id).first(), null, 'Erasure removes the response from storage');
  assert.equal((await request(`/exports/${started.id}/chunks/${manifest.chunks[0].ordinal}`, 'GET', undefined, source)).status, 409);
  console.log('PASS DESK-009 tenant isolation, audited reporting, survey transfer receipts and erasure');
}
