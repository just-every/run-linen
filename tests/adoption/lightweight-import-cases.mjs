import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const file=(name,text)=>({name,base64:Buffer.from(text).toString('base64')});
const dates='2026-01-02T10:00:00Z,2026-01-03T11:00:00Z';

/** Authenticated native file migration; provider exports are synthetic, the application and D1 are real. */
export async function lightweightImportChecks({ok,request,login,owner,steward,snapshot,db,h}) {
  const employee=await ok('/members','POST',{name:'Imported history outsider',email:'csv-employee@example.test',password:'synthetic-linen-1',roles:['employee']},owner,201);
  const employeeAuth=await login(employee.email??'csv-employee@example.test','synthetic-linen-1');
  const csvBase='/adoption/csv-imports/tickets',peopleBase='/adoption/csv-imports/people',assetBase='/adoption/csv-imports/assets',zendeskBase='/adoption/zendesk-imports';
  const csvInput={account:'synthetic-linen-1',files:[{...file('tickets.csv',`id,subject,description,type,status,requester,created_at,updated_at\r\nsynthetic-linen-1,"Dock, not detected","Original report\nwith another line",incident,resolved,synthetic-linen-1,${dates}\r\n`),format:'tickets-csv'}]};
  const peopleBody={account:'synthetic-linen-1',file:file('people.csv',`id,name,effective_at,observed_at,email\nsynthetic-linen-1,Avery Morgan,${dates},avery@example.test\nsynthetic-linen-2,Casey Rivera,${dates},casey@example.test\n`)};
  const assetBody={file:file('assets.csv','Asset Tag,Serial,Location,Status,Assigned To\nCSV-1,synthetic-linen-1001,Denver,Deployed,Avery Morgan\n')};
  const zendeskBytes=await readFile('tests/adoption/fixtures/zendesk/synthetic-linen-1.ndjson');
  const zendeskInput={account:'synthetic-linen-1',files:[{name:'tickets.ndjson',format:'tickets-json',base64:zendeskBytes.toString('base64')}]};
  for(const [base,body]of [[csvBase,{input:csvInput}],[peopleBase,peopleBody],[assetBase,assetBody],[zendeskBase,{input:zendeskInput}]]) {
    assert.equal((await request(base+'/dry-run','POST',body,employeeAuth)).status,403,'Only the current owner may review a file import');
    assert.equal((await request(base,'POST',{...body,acceptOmissions:true,reviewedFingerprint:'unreviewed',operationKey:'synthetic-linen-1'},employeeAuth)).status,403);
  }
  const persistentState=async()=>{
    const bucket=await h.artifacts(),artifacts=[];let cursor;
    do{
      const page=await bucket.list({cursor});
      for(const object of page.objects){const stored=await bucket.get(object.key);const bytes=Buffer.from(await stored.arrayBuffer());artifacts.push({key:object.key,metadata:object,text:bytes.toString('utf8'),base64:bytes.toString('base64')});}
      cursor=page.truncated?page.cursor:undefined;
    }while(cursor);
    return {rows:JSON.parse(await snapshot()),artifacts};
  };
  const noCsvRetention=async(input,label)=>{
    const original=Buffer.from(input.file.base64,'base64').toString('utf8');
    const inspect=value=>{
      if(typeof value==='string'){
        assert.ok(!value.includes(original),label+' must not persist the original CSV text');
        assert.ok(!value.includes(input.file.base64),label+' must not persist the original CSV base64');
        let nested;try{nested=JSON.parse(value);}catch{return;}
        if(nested!==value)inspect(nested);
      }else if(value&&typeof value==='object'){
        if(Array.isArray(value)&&value.length&&value.every(v=>Number.isInteger(v)&&v>=0&&v<=255))inspect(Buffer.from(value).toString('utf8'));
        for(const child of Object.values(value))inspect(child);
      }
    };
    const state=await persistentState();inspect(state);return state;
  };
  const fileDigest=input=>createHash('sha256').update(Buffer.from(input.file.base64,'base64')).digest('hex');
  const importTickets=async(base,input,key)=>{
    const before=await snapshot(),review=await ok(base+'/dry-run','POST',{input},owner,200,{'X-Test-Read-Only':'1'});
    assert.equal(await snapshot(),before,'A dry run does not write source or native state');
    assert.ok(review.records.every(r=>r.targets.length===1&&!r.rejection));
    const changed=structuredClone(input);changed.account+='-changed';
    assert.equal((await request(base,'POST',{input:changed,reviewedFingerprint:review.fingerprint,acceptOmissions:true,operationKey:key},owner)).status,409);
    assert.equal((await request(base,'POST',{input,reviewedFingerprint:review.fingerprint,operationKey:key},owner)).status,422);
    const body={input,reviewedFingerprint:review.fingerprint,acceptOmissions:true,operationKey:key};
    const job=await ok(base,'POST',body,owner,201);
    assert.equal((await ok(base,'POST',body,owner,201)).id,job.id,'Operation identity prevents duplicate imports');
    let state;for(let n=0;n<6;n++){state=await ok(`${base}/${job.id}/resume`,'POST',{},owner);if(state.state==='completed')break;}assert.equal(state.state,'completed');
    const records=[];for(const record of review.records){const id=record.targets[0].id;records.push(await ok('/work/'+id,'GET',undefined,owner));assert.equal((await request('/work/'+id,'GET',undefined,employeeAuth)).status,404);}
    assert.equal((await request(`${base}/${job.id}/artifacts/0`,'GET',undefined,employeeAuth)).status,404);
    assert.equal((await request('/adoption/freshservice-imports/'+job.id,'GET',undefined,owner)).status,404,'A job is scoped to its source door');
    assert.deepEqual(Buffer.from(await (await request(`${base}/${job.id}/artifacts/0`,'GET',undefined,owner)).arrayBuffer()),Buffer.from(input.files[0].base64,'base64'));
    for(const record of records){assert.equal(record.work.state,'paused');assert.equal(record.work.sensitivity,'restricted');}
    assert.equal((await ok(`${base}/${job.id}/resume`,'POST',{},owner)).state,'completed');
    for(const record of records)assert.deepEqual(await ok('/work/'+record.work.id,'GET',undefined,owner),record,'A completed resume cannot duplicate native history');
    return {review,job,records};
  };
  const csv=await importTickets(csvBase,csvInput,'synthetic-linen-csv');
  assert.equal(csv.records[0].work.created_at,'2026-01-02T10:00:00.000Z');assert.equal(csv.records[0].work.title,'Dock, not detected');assert.ok(csv.records[0].messages.some(m=>m.body==='Original report\nwith another line'));
  assert.equal(JSON.parse(csv.records[0].work.context_json).importedFrom,'csv');
  const duplicate=await ok(csvBase+'/dry-run','POST',{input:csvInput},owner);assert.equal(duplicate.records[0].targets[0].id,csv.review.records[0].targets[0].id,'A repeated source identity keeps the native target');
  console.log('PASS CSV tickets: authenticated read-only review, exact quoted text/timestamps, reviewed checkpoint apply, inert restricted native readback, exact originals, idempotence and source/employee denial');

  // Preserve the owner role while revoking this session after middleware has
  // authenticated it: an already-open import still cannot write from that session.
  const rr=await ok(peopleBase+'/dry-run','POST',peopleBody,owner),bodyBytes=Buffer.from(JSON.stringify({...peopleBody,reviewedFingerprint:rr.fingerprint,acceptOmissions:true}));
  const readId=crypto.randomUUID();let controller;
  const pending=h.fetch('http://localhost/api/v1'+peopleBase,{method:'POST',headers:{Origin:'http://localhost','Content-Type':'application/json',...owner,'X-Test-Body-Read':readId},body:new ReadableStream({start(c){controller=c;c.enqueue(bodyBytes.subarray(0,1));}}),duplex:'half'});
  let revokedSnapshot;
  try {
    assert.equal((await h.fetch('http://localhost/__test/body-read/'+readId,{signal:AbortSignal.timeout(10000)})).status,204);
    const ownerId=(await ok('/session','GET',undefined,owner)).principal.userId;
    await ok('/members/'+ownerId,'PATCH',{roles:['owner','auditor'],active:true},steward);revokedSnapshot=await snapshot();
  }finally{controller.enqueue(bodyBytes.subarray(1));controller.close();}
  const revoked=await pending;assert.equal(revoked.status,409,await revoked.clone().text());assert.equal(await snapshot(),revokedSnapshot,'A revoked streamed people import writes nothing');
  owner=await login('owner@example.test','fixture owner password');
  const beforePeopleStorage=await persistentState();
  const beforePeople=await snapshot(),pr=await ok(peopleBase+'/dry-run','POST',peopleBody,owner,200,{'X-Test-Read-Only':'1'});assert.equal(await snapshot(),beforePeople);
  assert.deepEqual(await noCsvRetention(peopleBody,'People dry run'),beforePeopleStorage,'People review writes neither D1 rows nor private artifacts');
  assert.deepEqual(pr.counts,{rows:2,ready:2,conflicts:0,unresolved:0});assert.ok(pr.omissions.some(o=>o.field==='email'));
  const pb={...peopleBody,reviewedFingerprint:pr.fingerprint,acceptOmissions:true};
  assert.equal((await request(peopleBase,'POST',{...pb,file:file('changed.csv',Buffer.from(peopleBody.file.base64,'base64').toString())},owner)).status,409);
  assert.equal((await request(peopleBase,'POST',{...pb,acceptOmissions:false},owner)).status,422);
  const created=await ok(peopleBase,'POST',pb,owner,201);assert.equal(created.created,2);
  await noCsvRetention(peopleBody,'People apply');
  const peopleAudit=(await db.prepare("SELECT target,detail_json FROM audit_events WHERE action='adoption.csv.people' AND target=?").bind(fileDigest(peopleBody)).all()).results;
  assert.equal(peopleAudit.length,1,'People import keeps the exact file digest for audit');
  assert.deepEqual(JSON.parse(peopleAudit[0].detail_json).personIds,created.people.map(p=>p.id));
  const people=(await ok('/people','GET',undefined,owner)).items.filter(p=>created.people.some(q=>q.id===p.id));
  assert.deepEqual(people.map(p=>p.name).sort(),['Avery Morgan','Casey Rivera']);
  for(const p of people){assert.equal(p.member_id,null);assert.equal(p.manager_id,null);assert.equal(p.source,'csv:synthetic-linen-1');assert.equal(p.effective_at,'2026-01-02T10:00:00.000Z');assert.equal(p.observed_at,'2026-01-03T11:00:00.000Z');assert.equal(p.source_id,created.people.find(q=>q.id===p.id).sourceId);}
  const existing=await ok(peopleBase+'/dry-run','POST',peopleBody,owner);assert.equal(existing.counts.unresolved,2);
  assert.equal((await request(peopleBase,'POST',{...pb,reviewedFingerprint:existing.fingerprint},owner)).status,409);
  const skip=await ok(peopleBase+'/dry-run','POST',{...peopleBody,skipIds:['synthetic-linen-1','synthetic-linen-2']},owner);assert.equal(skip.counts.unresolved,0);assert.equal(skip.counts.ready,0);
  // A native admission between review and apply prevents partial bulk mutation.
  const concurrent={...peopleBody,account:'synthetic-linen-race'},cr=await ok(peopleBase+'/dry-run','POST',concurrent,owner);
  await ok('/people','POST',{source:'csv:synthetic-linen-race',sourceId:'synthetic-linen-2',name:'Native reviewed person',effectiveAt:'2026-01-01T00:00:00Z',observedAt:'2026-01-01T00:00:00Z'},owner,201);
  assert.equal((await request(peopleBase,'POST',{...concurrent,reviewedFingerprint:cr.fingerprint,acceptOmissions:true},owner)).status,409);
  assert.ok(!(await ok('/people','GET',undefined,owner)).items.some(p=>p.source==='csv:synthetic-linen-race'&&p.source_id==='synthetic-linen-1'));
  console.log('PASS CSV people: review, atomic source facts, no account/manager binding, explicit omissions, no overwrite, skip conflicts and concurrent destination refusal');

  const beforeAssetStorage=await persistentState();
  const ar=await ok(assetBase+'/dry-run','POST',assetBody,owner,200,{'X-Test-Read-Only':'1'});
  assert.deepEqual(await noCsvRetention(assetBody,'Asset dry run'),beforeAssetStorage,'Asset review writes neither D1 rows nor private artifacts');
  const assets=await ok(assetBase,'POST',{...assetBody,reviewedFingerprint:ar.fingerprint,acceptOmissions:true},owner,201);
  await noCsvRetention(assetBody,'Asset apply');
  const assetAudit=await db.prepare("SELECT target FROM audit_events WHERE action='adoption.csv.import' AND target=?").bind(fileDigest(assetBody)).all();
  assert.equal(assetAudit.results.length,1,'Asset import keeps the exact file digest for audit');
  const asset=(await ok('/assets','GET',undefined,owner)).items.find(a=>a.id===assets.assets[0].id);assert.deepEqual([asset.serial,asset.state,asset.person_id,asset.location],['synthetic-linen-1001','stock',null,'Denver']);
  const custody=await ok(`/assets/${asset.id}/history`,'GET',undefined,owner);assert.equal(custody.items[0].kind,'record');assert.ok(custody.items[0].evidence.includes('SHA-256 '+fileDigest(assetBody)));assert.equal(asset.asset_tag,'CSV-1');assert.match(custody.items[0].evidence,/CSV status "Deployed"/);
  assert.equal((await ok(assetBase+'/dry-run','POST',assetBody,owner)).counts.unresolved,1);
  console.log('PASS CSV assets: owner-reviewed atomic stock record and typed custody, preserved source status without invented assignment, duplicate serial conflict');

  const zd=await importTickets(zendeskBase,zendeskInput,'synthetic-linen-zendesk');
  assert.equal(zd.records.length,2);assert.deepEqual(zd.records.map(r=>r.work.created_at),['2026-10-01T09:00:00.000Z','2026-10-02T00:00:00.000Z']);assert.ok(zd.records.flatMap(r=>r.messages).some(m=>m.visibility==='private'&&m.body.includes('PRIVATE')));
  assert.ok(zd.records.flatMap(r=>r.messages).some(m=>m.visibility==='public'&&m.body.includes('Public')));
  assert.ok(zd.records.every(r=>JSON.parse(r.work.context_json).importedFrom==='zendesk'));
  for(const [base,input,imported,key]of [[csvBase,csvInput,csv,'synthetic-linen-csv'],[zendeskBase,zendeskInput,zd,'synthetic-linen-zendesk']]){
    const clean=await importTickets(base,{...input,account:input.account+'-undo'},key+'-undo');
    let undone;for(let n=0;n<clean.records.length+2;n++){undone=await ok(`${base}/${clean.job.id}/undo`,'POST',{},owner);if(undone.state==='undone')break;}
    assert.equal(undone.state,'undone','Unchanged imported history remains undoable');
    for(const record of clean.records)assert.equal((await request('/work/'+record.work.id,'GET',undefined,owner)).status,404);
    const target=imported.records.at(-1).work.id,body=key+' later native correction';
    await ok(`/work/${target}/messages`,'POST',{body,visibility:'private',sourceMessageId:key+'-native-edit'},owner,201);
    const edited=await ok('/work/'+target,'GET',undefined,owner);
    assert.equal(edited.messages.filter(m=>m.body===body&&m.visibility==='private').length,1);
    const refused=await request(`${base}/${imported.job.id}/undo`,'POST',{},owner);
    assert.equal(refused.status,409,await refused.clone().text());assert.equal((await refused.json()).error.code,'NATIVE_EDIT_CONFLICT');
    assert.deepEqual(await ok('/work/'+target,'GET',undefined,owner),edited,'Refused undo preserves the complete native record and later correction');
    for(const record of imported.records.filter(r=>r.work.id!==target))assert.deepEqual(await ok('/work/'+record.work.id,'GET',undefined,owner),record,'Refused undo preserves the other imported tickets');
    assert.equal((await request(`${base}/${imported.job.id}/undo`,'POST',{},owner)).status,409,'Retry cannot bypass the later native edit');
    assert.deepEqual(await ok('/work/'+target,'GET',undefined,owner),edited);
  }
  console.log('PASS CSV and Zendesk undo: unchanged imports reverse; later native private corrections refuse undo and retry without losing native records or messages');
  console.log('PASS people and asset CSV non-retention: dry runs leave D1 and private artifacts unchanged, apply retains no original text or base64, source facts and exact SHA-256 audit digests survive');
  const raw=JSON.parse(zendeskBytes.toString().split('\n')[0]).ticket;
  for(const bad of [{...raw,comments:undefined},{...raw,comments:[{...raw.comments[0],public:undefined}]},{...raw,id:9007199254740992}]){
    const input={...zendeskInput,files:[{...zendeskInput.files[0],base64:Buffer.from(JSON.stringify({ticket:bad})).toString('base64')}]};
    assert.equal((await request(zendeskBase+'/dry-run','POST',{input},owner)).status,422);
  }
  const wrapped={...zendeskInput,account:'synthetic-linen-wrapped',files:[{...zendeskInput.files[0],base64:Buffer.from(JSON.stringify({tickets:zendeskBytes.toString().trim().split('\n').map(JSON.parse)})).toString('base64')}]};
  assert.equal((await ok(zendeskBase+'/dry-run','POST',{input:wrapped},owner)).records.length,2);
  // Related source erasure withdraws retained bytes and prevents unsanitized replay; unrelated CSV stays readable.
  const erased=await ok('/adoption/erase','POST',{identity:'user:'+raw.requester_id},owner);assert.ok(!erased.pendingDomains.includes('freshservice-import'),JSON.stringify(erased));
  assert.equal((await request(`${zendeskBase}/${zd.job.id}/artifacts/0`,'GET',undefined,owner)).status,410);
  assert.ok([409,422].includes((await request(zendeskBase+'/dry-run','POST',{input:zendeskInput},owner)).status));
  assert.equal((await request(`${csvBase}/${csv.job.id}/artifacts/0`,'GET',undefined,owner)).status,200);
  console.log('PASS Zendesk documented NDJSON/wrapped export: exact timestamps/visibility/attribution, inert native records, strict malformed-history refusal, scoped originals, erasure and replay refusal');
  await ok('/adoption/erase','POST',{identity:created.people[0].id},owner);
  assert.ok([409,422].includes((await request(peopleBase+'/dry-run','POST',peopleBody,owner)).status),'Erased people cannot be reimported');
  for(const table of ['execution_grants','execution_plans','execution_outbox','work_intake_events','work_obligations'])assert.equal((await db.prepare(`SELECT count(*) n FROM ${table}`).first()).n,0,table+' stays inert');
}

export async function jiraImportChecks({ ok, request, owner, foreign, employee, db }) {
  const base = '/adoption/jira-imports';
  const bytes = await readFile(new URL('./fixtures/jira/Jira.csv', import.meta.url));
  const input = {
    account: 'northwind',
    timezone: '-05:00',
    files: [{ name: 'Jira.csv', format: 'tickets-csv', base64: bytes.toString('base64') }],
  };
  const withCsv = text => ({ ...input, files: [{ ...input.files[0], base64: Buffer.from(text).toString('base64') }] });
  const dryRun = (auth, value = input) => ok(base + '/dry-run', 'POST', { input: value }, auth, 200, { 'X-Test-Read-Only': '1' });
  const jobBody = (review, operationKey, value = input) => ({ input: value, reviewedFingerprint: review.fingerprint, acceptOmissions: true, operationKey });
  async function complete(auth, job, count = 13) {
    let current = job;
    for (let i = 0; i < count && current.state !== 'completed'; i++) {
      current = await ok(base + '/' + job.id + '/resume', 'POST', {}, auth);
    }
    assert.equal(current.state, 'completed');
    assert.equal(current.checkpoint, count);
  }
  async function importedRows(workspace) {
    return (await db.prepare("SELECT id, requester_id FROM work_records WHERE workspace_id=? AND json_extract(context_json, '$.importedFrom')='jira' ORDER BY id")
      .bind(workspace).all()).results;
  }

  const workspace = (await ok('/session', 'GET', undefined, owner)).principal.workspaceId;
  const foreignWorkspace = (await ok('/session', 'GET', undefined, foreign)).principal.workspaceId;
  const review = await dryRun(owner);
  assert.deepEqual(await importedRows(workspace), []);
  assert.deepEqual([review.counts.input, review.counts.unique, review.counts.duplicates, review.counts.effects], [14, 13, 1, 13]);
  assert.equal(review.diagnostics.find(item => item.code === 'DUPLICATE_SOURCE')?.location.row, 16);
  const omitted = id => review.records.find(record => record.sourceId === id).omissions.map(item => item.field).filter(Boolean);
  assert.deepEqual(omitted('10701'), ['Project key', 'Project name', 'Priority', 'Resolution', 'Assignee', 'Assignee Id', 'Reporter', 'Custom field (Request Type)', 'Comment', 'Labels', 'requester']);
  assert.ok(!omitted('10702').includes('Comment'));
  assert.ok(omitted('10713').includes('Attachment'));
  assert.equal((await request(base + '/dry-run', 'POST', { input }, employee)).status, 403);
  assert.equal((await request(base, 'POST', jobBody(review, 'jira-import'), employee)).status, 403);
  assert.equal((await request(base + '/dry-run', 'POST', {}, employee)).status, 403);

  const csv = bytes.toString('utf8');
  const invalidDate = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('04/Nov/26 12:00 AM', '31/Nov/26 12:00 AM')) }, owner);
  assert.equal(invalidDate.status, 422);
  assert.match((await invalidDate.json()).error.message, /line 2 Created.*not a valid calendar time/);
  const duplicate = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('VPN says', 'VPN originally said')) }, owner);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'DUPLICATE_SOURCE_CONFLICT');
  const ambiguous = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('Issue key,Issue id', 'Issue id,Issue id')) }, owner);
  assert.equal(ambiguous.status, 422);
  assert.match((await ambiguous.json()).error.message, /Ambiguous Jira CSV column: issue id/);
  const missingZone = await request(base + '/dry-run', 'POST', { input: { ...input, timezone: undefined } }, owner);
  assert.equal(missingZone.status, 422);
  assert.match((await missingZone.json()).error.message, /Set timezone/);
  const moved = { ...jobBody(review, 'jira-import'), input: { ...input, timezone: 'UTC' } };
  assert.equal((await request(base, 'POST', moved, owner)).status, 409, 'The source timezone is bound to review');
  const newLabels = csv.replace('Issue key,Issue id,Issue Type', 'Work item key,Work item id,Work type');
  assert.equal((await dryRun(owner, withCsv(newLabels))).counts.effects, 13);
  const twentyFourHour = csv.replaceAll('12:00 AM', '00:00').replaceAll('12:00 PM', '12:00');
  assert.equal((await dryRun(owner, withCsv(twentyFourHour))).counts.effects, 13);

  const body = jobBody(review, 'jira-import');
  const job = await ok(base, 'POST', body, owner, 201);
  assert.equal((await ok(base, 'POST', body, owner, 201)).id, job.id);
  await complete(owner, job);
  const nativeId = sourceId => review.records.find(record => record.sourceId === sourceId).targets[0].id;
  const incidentId = nativeId('10701');
  const incident = await ok('/work/' + incidentId, 'GET', undefined, owner);
  assert.equal(incident.work.title, 'VPN says "No route", Montréal office');
  assert.deepEqual([incident.work.kind, incident.work.created_at, incident.work.updated_at], ['incident', '2026-11-04T05:00:00.000Z', '2026-11-04T17:00:00.000Z']);
  assert.deepEqual(JSON.parse(incident.work.context_json), {
    historyOnly: true, importedFrom: 'jira', sourceKey: 'HELP-201', sourceStatus: 'Resolved', sourceTicketId: '10701', sourceType: 'Incident',
  });
  assert.deepEqual(incident.messages.map(message => message.body), ['À chaque connexion, le client affiche "No route".\r\nLe partage réseau ne répond plus.']);
  const blank = await ok('/work/' + nativeId('10702'), 'GET', undefined, owner);
  const noAccount = await ok('/work/' + nativeId('10703'), 'GET', undefined, owner);
  assert.equal(blank.work.title, 'New monitor for reception');
  assert.deepEqual(blank.messages, []);
  assert.notEqual(blank.work.requester_id, noAccount.work.requester_id, 'Missing reporter IDs do not merge historical people');
  const change = await ok('/work/' + nativeId('10705'), 'GET', undefined, owner);
  assert.equal(change.work.kind, 'request');
  assert.equal(JSON.parse(change.work.context_json).sourceType, 'Change');
  const leapDay = await ok('/work/' + nativeId('10707'), 'GET', undefined, owner);
  assert.equal(leapDay.work.title, 'カメラが認識されない');
  assert.equal(leapDay.work.created_at, '2024-03-01T04:59:00.000Z');
  const rows = await importedRows(workspace);
  assert.equal(rows.length, 13);
  const held = await db.prepare("SELECT count(*) n FROM work_records WHERE workspace_id=? AND json_extract(context_json, '$.importedFrom')='jira' AND state='paused' AND sensitivity='restricted' AND assignee_id IS NULL").bind(workspace).first();
  assert.equal(held.n, 13);
  const original = await request(base + '/' + job.id + '/artifacts/0', 'GET', undefined, owner);
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);

  const replay = await dryRun(owner);
  assert.deepEqual(replay.records, review.records);
  const replayJob = await ok(base, 'POST', jobBody(replay, 'jira-import-replay'), owner, 201);
  await complete(owner, replayJob);
  assert.deepEqual(await importedRows(workspace), rows);
  assert.deepEqual(await ok('/work/' + incidentId, 'GET', undefined, owner), incident);

  const lines = csv.split('\r\n');
  const slicedInput = withCsv(`${lines[0]}\r\n${lines.find(line => line.includes(',HELP-202,'))}\r\n`);
  const slicedReview = await dryRun(owner, slicedInput);
  assert.equal(slicedReview.records[0].targets[0].id, nativeId('10702'));
  const slicedJob = await ok(base, 'POST', jobBody(slicedReview, 'jira-sliced-replay', slicedInput), owner, 201);
  await complete(owner, slicedJob, 1);
  assert.deepEqual(await importedRows(workspace), rows);
  const conflictInput = withCsv(Buffer.from(slicedInput.files[0].base64, 'base64').toString('utf8').replace('New monitor', 'Different monitor'));
  const conflictReview = await dryRun(owner, conflictInput);
  const conflictJob = await ok(base, 'POST', jobBody(conflictReview, 'jira-changed-replay', conflictInput), owner, 201);
  const conflict = await request(`${base}/${conflictJob.id}/resume`, 'POST', {}, owner);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'SOURCE_ID_CONTENT_CONFLICT');
  assert.equal((await ok(`/work/${nativeId('10702')}`, 'GET', undefined, owner)).work.title, 'New monitor for reception');

  for (const auth of [foreign, employee]) {
    assert.equal((await request('/work/' + incidentId, 'GET', undefined, auth)).status, 404);
    assert.equal((await request(base + '/' + job.id + '/artifacts/0', 'GET', undefined, auth)).status, 404);
  }
  assert.equal((await request(base + '/' + job.id + '/resume', 'POST', {}, foreign)).status, 404);
  assert.deepEqual(await importedRows(foreignWorkspace), []);
  const foreignReview = await dryRun(foreign);
  assert.notEqual(foreignReview.fingerprint, review.fingerprint);
  assert.ok(foreignReview.records.every(record => record.targets[0].id !== nativeId(record.sourceId)));
  assert.equal((await request(base, 'POST', jobBody(review, 'jira-import'), foreign)).status, 409);
  const foreignJob = await ok(base, 'POST', jobBody(foreignReview, 'jira-import'), foreign, 201);
  await complete(foreign, foreignJob);
  assert.equal((await importedRows(foreignWorkspace)).length, 13);
  assert.deepEqual(await importedRows(workspace), rows);
  assert.equal((await request('/work/' + foreignReview.records[0].targets[0].id, 'GET', undefined, owner)).status, 404);

  // A comment-only identity must remove opaque CSV custody. Reusing the
  // identity in a different issue after erasure must also be refused.
  const author = 'comment-only-user-213';
  const extraCsv = 'Summary,Issue key,Issue id,Issue Type,Status,Created,Updated,Description,Comment\n'
    + `Historic request,HELP-301,10801,Service Request,Done,04/Nov/26 08:00,04/Nov/26 14:00,,04/Nov/26 12:00;${author};Private Jira history\n`;
  const extraInput = withCsv(extraCsv);
  const extraReview = await dryRun(owner, extraInput);
  const extraJob = await ok(base, 'POST', jobBody(extraReview, 'jira-comment-custody', extraInput), owner, 201);
  await complete(owner, extraJob, 1);
  const erased = await ok('/adoption/erase', 'POST', { identity: author }, owner);
  assert.equal(erased.state, 'completed', JSON.stringify(erased));
  assert.equal((await request(`${base}/${extraJob.id}/artifacts/0`, 'GET', undefined, owner)).status, 410);
  assert.equal((await request(`${base}/${job.id}/artifacts/0`, 'GET', undefined, owner)).status, 200);
  const postErasure = await request(`${base}/dry-run`, 'POST', { input: withCsv(extraCsv.replace('HELP-301,10801', 'HELP-302,10802')) }, owner);
  assert.equal(postErasure.status, 409);
  assert.equal((await postErasure.json()).error.code, 'identity_erased');
  const proseOnlyInput = withCsv('Summary,Issue key,Issue id,Issue Type,Status,Created,Updated,Description\n'
    + `Historic request,HELP-303,10803,Service Request,Done,04/Nov/26 08:00,04/Nov/26 14:00,Contact ${author} about the request.\n`);
  const proseOnly = await request(base + '/dry-run', 'POST', { input: proseOnlyInput }, owner);
  assert.equal(proseOnly.status, 409);
  assert.equal((await proseOnly.json()).error.code, 'identity_erased');
  assert.equal((await dryRun(foreign, proseOnlyInput)).counts.effects, 1);
  console.log('PASS Jira Cloud CSV: omissions, native mapping, duplicate and sliced replay, conflict refusal, restricted originals, erasure and workspace isolation');
}

export async function jiraJsonImportChecks({ ok, request, owner, employee, foreign, snapshot, h }) {
  const base = '/adoption/jira-imports';
  const files = await Promise.all(['issues.json', 'HELP-41-comments.json'].map(async name => ({
    name, base64: (await readFile(`tests/adoption/fixtures/jira/${name}`)).toString('base64'),
  })));
  const input = { account: 'synthetic-linen', files };
  const before = await snapshot();
  const preview = await ok(`${base}/dry-run`, 'POST', { input }, owner, 200, { 'X-Test-Read-Only': '1' });
  assert.equal(await snapshot(), before, 'Preview must not write a job, ticket, or artifact');
  assert.deepEqual(preview.jiraCounts, { issues: 2, publicComments: 1, privateComments: 3, omittedComments: 2 });
  assert.deepEqual(preview.issueKeys, { 10401: 'HELP-41', 10402: 'HELP-42' });
  assert.ok(preview.omissions.some(reason => /Attachments/.test(reason)));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'attachment')));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2004')));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2005' && /updated/.test(item.reason))));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2005.author' && /active/.test(item.reason))));
  assert.doesNotMatch(JSON.stringify(preview), /Internal diagnostic|Unknown visibility content|Conflicting visibility content/);
  assert.equal((await request(`${base}/dry-run`, 'POST', { input }, employee)).status, 403);
  assert.equal((await request(base, 'GET', undefined, employee)).status, 403);

  const operationKey = 'jira-fixture-apply';
  const create = { input, reviewedFingerprint: preview.fingerprint, operationKey, acceptOmissions: true };
  assert.equal((await request(base, 'POST', { ...create, acceptOmissions: false }, owner)).status, 422);
  assert.equal((await request(base, 'POST', { ...create, input: { ...input, account: 'wrong-site' } }, owner)).status, 422);
  const renamed = { ...input, files: [{ ...files[0], name: 'renamed.json' }, files[1]] };
  assert.equal((await request(base, 'POST', { ...create, input: renamed }, owner)).status, 409);
  assert.equal(await snapshot(), before);
  const job = await ok(base, 'POST', create, owner, 201);
  const first = await ok(`${base}/${job.id}/apply`, 'POST', {}, owner);
  assert.equal(first.state, 'applying');
  assert.equal(first.checkpoint, 1);
  const ids = Object.fromEntries(preview.records.map(row => [preview.issueKeys[row.sourceId], row.targets[0].id]));
  const paths = Object.values(ids).map(id => `/work/${id}`);
  const between = await Promise.all(paths.map(path => request(path, 'GET', undefined, owner)));
  assert.deepEqual(between.map(r => r.status).sort(), [200, 404]);
  await h.stop();
  await h.start();

  assert.deepEqual((await ok(base, 'GET', undefined, owner)).jobs, [{ id: job.id, state: 'applying', checkpoint: 1, total: 2 }]);
  assert.deepEqual((await ok(base, 'GET', undefined, foreign)).jobs, []);
  assert.equal((await request(`${base}/${job.id}/resume`, 'POST', {}, foreign)).status, 404);
  assert.equal((await request(`${base}/${job.id}/tickets`, 'GET', undefined, foreign)).status, 404);
  const completed = await ok(`${base}/${job.id}/resume`, 'POST', {}, owner);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.checkpoint, 2);
  assert.deepEqual(await ok(`${base}/${job.id}/resume`, 'POST', {}, owner), completed);
  assert.equal((await ok(base, 'POST', create, owner, 201)).id, job.id);
  const importedTickets = await ok(`${base}/${job.id}/tickets`, 'GET', undefined, owner);
  assert.deepEqual(importedTickets.tickets, Object.entries(ids).map(([issueKey, id]) => ({ issueKey, id })));
  const replay = await ok(base, 'POST', { ...create, operationKey: 'jira-fixture-replay' }, owner, 201);
  assert.notEqual(replay.id, job.id);
  await ok(`${base}/${replay.id}/resume`, 'POST', {}, owner);
  assert.equal((await ok(`${base}/${replay.id}/resume`, 'POST', {}, owner)).state, 'completed');
  assert.deepEqual(await ok(`${base}/${replay.id}/tickets`, 'GET', undefined, owner), importedTickets);

  const ticket = await ok(`/work/${ids['HELP-41']}`, 'GET', undefined, owner);
  const second = await ok(`/work/${ids['HELP-42']}`, 'GET', undefined, owner);
  for (const [key, result] of [['HELP-41', ticket], ['HELP-42', second]]) {
    assert.equal(result.work.state, 'paused');
    assert.equal(result.work.sensitivity, 'restricted');
    assert.equal(result.work.assignee_id, null);
    assert.equal(JSON.parse(result.work.context_json).sourceIssueKey, key);
  }
  assert.equal(ticket.work.created_at, '2025-03-12T12:30:00.000Z');
  assert.equal(ticket.work.updated_at, '2025-03-12T14:00:00.000Z');
  assert.deepEqual(ticket.messages.map(m => [m.source_key, m.visibility]), [
    ['jira:description', 'private'], ['jira:comment:2001', 'public'], ['jira:comment:2002', 'private'], ['jira:comment:2005', 'private'],
  ]);
  assert.deepEqual(second.messages.map(m => [m.body, m.visibility]), [['Reserved a laptop.', 'private']]);
  const activity = await ok(`/work/${ids['HELP-41']}/activity`, 'GET', undefined, owner);
  assert.deepEqual(activity.items.map(event => [event.actor, event.at, event.visibility]), [
    ['Jordan Reporter', '2025-03-12T12:30:00.000Z', 'private'],
    ['Jordan Reporter', '2025-03-12T13:15:00.000Z', 'public'],
    ['Casey Technician', '2025-03-12T13:17:00.000Z', 'private'],
    ['Casey Technician', '2025-03-12T13:23:00.000Z', 'private'],
  ]);
  for (const unauthorized of [employee, foreign]) {
    assert.equal((await request(`/work/${ids['HELP-41']}`, 'GET', undefined, unauthorized)).status, 404);
    assert.equal((await request(`/work/${ids['HELP-41']}/activity`, 'GET', undefined, unauthorized)).status, 404);
    assert.ok([403, 404].includes((await request(`${base}/${job.id}/artifacts/1`, 'GET', undefined, unauthorized)).status));
    assert.ok([403, 404].includes((await request(`${base}/${job.id}/tickets`, 'GET', undefined, unauthorized)).status));
  }

  const db = await h.db();
  const count = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()).n;
  assert.equal(await count("SELECT count(*) n FROM work_records WHERE json_extract(context_json,'$.importedFrom')='jira' AND json_extract(context_json,'$.sourceIssueId') IS NOT NULL"), 2);
  assert.equal(await count('SELECT count(*) n FROM execution_outbox WHERE work_id IN (?,?)', ...Object.values(ids)), 0);
  assert.equal(await count('SELECT count(*) n FROM work_commitments WHERE work_id IN (?,?)', ...Object.values(ids)), 0);
  const originals = await ok(`${base}/${job.id}/artifacts`, 'GET', undefined, owner);
  const commentFile = originals.artifacts.findIndex(artifact => artifact.name === files[1].name);
  assert.notEqual(commentFile, -1);
  const artifactPath = `${base}/${job.id}/artifacts/${commentFile}`;
  const artifact = await request(artifactPath, 'GET', undefined, owner);
  assert.equal(artifact.status, 200);
  assert.equal(Buffer.from(await artifact.arrayBuffer()).toString('base64'), files[1].base64);

  const erasure = await ok('/adoption/erase', 'POST', { identity: 'historical-technician' }, owner);
  assert.ok(!erasure.pendingDomains.includes('freshservice-import'), JSON.stringify(erasure));
  assert.equal((await request(artifactPath, 'GET', undefined, owner)).status, 410);
  assert.equal((await request(`${base}/dry-run`, 'POST', { input }, owner)).status, 409);
  const proseOnlyIssue = {
    id: '10403', key: 'HELP-43', fields: {
      summary: 'Historical handoff', description: 'The prior contact was historical-technician for this request.',
      created: '2025-03-12T12:30:00Z', updated: '2025-03-12T14:00:00Z',
    },
  };
  const proseOnlyInput = { account: input.account, files: [{
    name: 'handoff.json', base64: Buffer.from(JSON.stringify(proseOnlyIssue)).toString('base64'),
  }] };
  const proseOnly = await request(`${base}/dry-run`, 'POST', { input: proseOnlyInput }, owner);
  assert.equal(proseOnly.status, 409);
  assert.equal((await proseOnly.json()).error.code, 'identity_erased');
  assert.equal((await ok(`${base}/dry-run`, 'POST', { input: proseOnlyInput }, foreign)).counts.effects, 1);
  const erased = await ok(`/work/${ids['HELP-41']}`, 'GET', undefined, owner);
  assert.ok(erased.messages.every(message => message.body === '[erased]'));
  console.log('PASS saved Jira Cloud issue and JSM comment import: read-only preview, restricted paused history, source attribution and visibility, durable restart, tenant scope and erasure');
}
