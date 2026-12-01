import { ticketMiningChecks } from '../intelligence/ticket-mining-cases.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { importHarness } from './freshservice-import-harness.mjs';
import { serviceNowImportChecks } from './servicenow-import-cases.mjs';
import { lightweightImportChecks, jiraJsonImportChecks, jiraImportChecks } from './lightweight-import-cases.mjs';
import { snipeitImportChecks } from './snipeit-import-cases.mjs';

async function freshserviceChecks() {
  const h=await importHarness(),base='/adoption/freshservice-imports',origin='http://localhost';
  async function request(path,method='GET',body,auth={},extra={}){return h.fetch(origin+'/api/v1'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...auth,...extra},body:body===undefined?undefined:JSON.stringify(body)});}
  async function ok(path,method,body,auth,status=200,extra={}){const r=await request(path,method,body,auth,extra);assert.equal(r.status,status,`${path}: ${await r.clone().text()}`);return r.json();}
  async function login(email,password){const r=await request('/login','POST',{email,password});assert.equal(r.status,200,await r.clone().text());return session(r);}
  async function session(r){const auth={Cookie:r.headers.get('set-cookie').split(';')[0]};auth['X-Linen-CSRF']=(await ok('/session','GET',undefined,auth)).csrfToken;return auth;}
  async function snapshot(){
   const db=await h.db(),tables=(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results;
   const rows=[];
   // D1 reads cross Miniflare's local HTTP bridge; keep full snapshots bounded.
   for(const {name} of tables)rows.push([name,(await db.prepare(`SELECT * FROM "${name}"`).all()).results]);
   return JSON.stringify(rows);
  }
  async function complete(id,owner){let result;for(let i=0;i<8;i++){result=await ok(`${base}/${id}/resume`,'POST',{},owner);if(result.state==='completed')return result;}assert.fail(JSON.stringify(result));}
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const jsonBytes = value => Buffer.from(JSON.stringify(value)).toString('base64');
  async function checkDownload(file, bytes, auth) {
   const response = await request('/attachments/'+file.id, 'GET', undefined, auth);
   assert.equal(response.status, 200);
   assert.equal(response.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
   assert.equal(file.size, bytes.length);
   assert.equal(file.sha256, hash(bytes));
   assert.equal(hash(Buffer.from(await response.arrayBuffer())), file.sha256);
  }
  try{
   await h.start();
   const setup=await request('/setup','POST',{email:'owner@example.test',name:'Owner',password:'fixture owner password',workspaceName:'Freshservice Test'});assert.equal(setup.status,201,await setup.clone().text());
   let owner=await session(setup);const me=await ok('/session','GET',undefined,owner);
   await ok('/members','POST',{email:'steward@example.test',name:'Steward',password:'fixture steward password',roles:['owner']},owner,201);
   const steward=await login('steward@example.test','fixture steward password');
   const employee=await ok('/members','POST',{email:'alex@example.test',name:'Alex',password:'fixture employee password',roles:['employee']},owner,201);
   const employeeAuth=await login('alex@example.test','fixture employee password');
   const stranger=await ok('/members','POST',{email:'stranger@example.test',name:'Stranger',password:'fixture stranger password',roles:['employee']},owner,201);
   const strangerAuth=await login('stranger@example.test','fixture stranger password');
   const directory = 'tests/adoption/fixtures/freshservice/';
   const pages = JSON.parse(await readFile(directory+'conversations-101.json', 'utf8'));
   const ticket = JSON.parse(await readFile(directory+'ticket-103.json', 'utf8'));
   const privateBytes = Buffer.alloc(42, 0xff);
   const replyBytes = Buffer.from('Public replacement details');
   const ticketBytes = createHash('shake256', {outputLength:260 * 1024}).update('synthetic printer scan').digest();
   pages.conversations[0].attachments = [
    {id:902, name:'replacement.txt', content_type:'Text/Plain', size:replyBytes.length},
    {id:904, name:'missing.txt', content_type:'text/plain', size:1},
   ];
   Object.assign(ticket.ticket, {id:104, requester_id:78, attachments:[
    {id:903, name:'printer scan.bin', content_type:'application/octet-stream', size:ticketBytes.length},
   ]});
   const input = {account:'documented-fixture', identities:{'alex@example.test':employee.id,'user:78':employee.id}, files:[
    {name:'tickets.csv', format:'tickets-csv', base64:(await readFile(directory+'tickets.csv')).toString('base64')},
    {name:'conversations-101.json', format:'conversations-json', ticketId:'101', base64:jsonBytes(pages)},
    {name:'ticket-104.json', format:'ticket-json', base64:jsonBytes(ticket)},
    {name:'diagnostic.txt', format:'attachment-file', ticketId:'101', conversationId:'802', attachmentId:'901', base64:privateBytes.toString('base64')},
    {name:'replacement.txt', format:'attachment-file', ticketId:'101', conversationId:'801', attachmentId:'902', base64:replyBytes.toString('base64')},
    {name:'saved-ticket-scan.bin', format:'attachment-file', ticketId:'104', attachmentId:'903', base64:ticketBytes.toString('base64')},
   ]};
   const before=await snapshot(),review=await ok(`${base}/dry-run`,'POST',{input},owner,200,{'X-Test-Read-Only':'1'});
   assert.equal(await snapshot(),before,'Dry-run changed persistent state');
   assert.equal(review.counts.input,3);assert.equal(review.counts.effects,3);assert.equal(review.counts.attachments,3);
   assert.ok(review.records.every(r=>r.omissions.length>=3));
   const ticketReview = review.records.find(r => r.sourceId === '101');
   assert.deepEqual(ticketReview.attachments.map(file => [file.conversationId,file.visibility,file.sha256]), [
    ['801','public',hash(replyBytes)], ['802','private',hash(privateBytes)],
   ]);
   assert.ok(ticketReview.omissions.some(item => item.field === 'attachments' && item.reason.startsWith('1 attachment')));
   for (const field of ['conversations[].body','conversations[].updated_at','conversations[].incoming',
    'conversations[].attachments[].attachment_url','conversations[].attachments[].content_type']) {
    assert.ok(ticketReview.omissions.some(item => item.field === field), field);
   }
   assert.ok(review.records.find(r=>r.sourceId==='104').omissions.some(item=>item.field==='description'));
   assert.equal(ticketReview.attachments[0].contentType,'text/plain');
   assert.ok(!JSON.stringify(review).includes(privateBytes.toString('base64')));
   assert.equal((await request(`${base}/dry-run`,'POST',{input},employeeAuth)).status,403);
   for (const change of [{conversationId:'801'}, {ticketId:'102'}, {base64:'AA=='}]) {
    const invalid = structuredClone(input);
    Object.assign(invalid.files.find(file => file.attachmentId === '901'), change);
    assert.equal((await request(`${base}/dry-run`,'POST',{input:invalid},owner)).status,422);
   }
   const withSignedUrl = structuredClone(input), signedPage = structuredClone(pages);
   signedPage.conversations[0].attachments[0].attachment_url = '/attachments/902?%61ccess_token=fixture-credential';
   withSignedUrl.files.find(file=>file.format==='conversations-json').base64 = jsonBytes(signedPage);
   assert.equal((await request(`${base}/dry-run`,'POST',{input:withSignedUrl},owner)).status,409);
   const duplicate = structuredClone(input);
   duplicate.files.push({...input.files.find(file => file.attachmentId === '901'), name:'duplicate.txt'});
   assert.equal((await request(`${base}/dry-run`,'POST',{input:duplicate},owner)).status,422);
   const changed=structuredClone(input);changed.account='changed-account';
   const rejected=await request(base,'POST',{input:changed,reviewedFingerprint:review.fingerprint,operationKey:'changed',acceptOmissions:true},owner);assert.equal(rejected.status,409,await rejected.clone().text());
   const changedFile = structuredClone(input);
   changedFile.files.find(file => file.attachmentId === '901').base64 = Buffer.alloc(42, 1).toString('base64');
   assert.equal((await request(base,'POST',{input:changedFile,reviewedFingerprint:review.fingerprint,operationKey:'changed-bytes',acceptOmissions:true},owner)).status,409);
   assert.equal(await snapshot(),before,'Changed review persisted a job');
   console.log('PASS SELECT-only dry-run, explicit omissions, current-role denial and changed-review rejection');
   const create={input,reviewedFingerprint:review.fingerprint,operationKey:'first-import',acceptOmissions:true};
   // Keep a real authenticated POST open while another owner revokes its session
   // version, without removing the actor's current owner role.
   const readId=crypto.randomUUID(),body=Buffer.from(JSON.stringify(create));let bodyController;
   const pending=h.fetch(origin+'/api/v1'+base,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...owner,'X-Test-Body-Read':readId},body:new ReadableStream({start(controller){bodyController=controller;controller.enqueue(body.subarray(0,1));}}),duplex:'half'});
   let revokedSnapshot;
   try{
    const reading=await h.fetch(origin+'/__test/body-read/'+readId,{signal:AbortSignal.timeout(10000)});assert.equal(reading.status,204);
    await ok('/members/'+me.principal.userId,'PATCH',{roles:['owner','auditor'],active:true},steward);
    assert.equal((await request('/session','GET',undefined,owner)).status,401);
    revokedSnapshot=await snapshot();
   }finally{bodyController.enqueue(body.subarray(1));bodyController.close();}
   const revoked=await pending;assert.equal(revoked.status,409,await revoked.clone().text());
   assert.equal(await snapshot(),revokedSnapshot,'Revoked in-flight import persisted data');
   owner=await login('owner@example.test','fixture owner password');
   console.log('PASS native session version revocation fences an already authenticated streaming import without persisting data');
   const job=await ok(base,'POST',create,owner,201);assert.equal((await ok(base,'POST',create,owner,201)).id,job.id);
   const partial=await ok(`${base}/${job.id}/apply`,'POST',{},owner);assert.equal(partial.checkpoint,1);assert.equal(partial.state,'applying');
   await h.stop();await h.start();await complete(job.id,owner);await complete(job.id,owner);
   const workId=ticketReview.targets[0].id;
   const native=await ok('/work/'+workId,'GET',undefined,owner);assert.equal(native.work.state,'paused');assert.equal(native.messages.length,3);assert.ok(native.messages.some(m=>m.visibility==='private'&&m.body.includes('PRIVATE diagnostic')));
   assert.equal(native.attachments.length,2);
   const privateFile=native.attachments.find(file=>file.name==='diagnostic.txt'), replyFile=native.attachments.find(file=>file.name==='replacement.txt');
   assert.equal(privateFile.visibility,'private');
   assert.equal(replyFile.visibility,'public');
   await checkDownload(privateFile, privateBytes, owner);
   await checkDownload(replyFile, replyBytes, employeeAuth);
   assert.equal((await request('/attachments/'+privateFile.id,'GET',undefined,employeeAuth)).status,404);
   const employeeRead=await ok('/work/'+workId,'GET',undefined,employeeAuth);assert.equal(employeeRead.messages.length,2);assert.ok(!JSON.stringify(employeeRead).includes('PRIVATE diagnostic'));
   assert.deepEqual(employeeRead.attachments.map(file=>file.id),[replyFile.id]);
   const ticketId=review.records.find(r=>r.sourceId==='104').targets[0].id;
   const ticketRead=await ok('/work/'+ticketId,'GET',undefined,employeeAuth);
   assert.equal(ticketRead.attachments.length,1);
   const [ticketFile]=ticketRead.attachments;
   assert.equal(ticketFile.name,'printer scan.bin');
   assert.equal(ticketFile.visibility,'public');
   await checkDownload(ticketFile, ticketBytes, employeeAuth);
   assert.equal((await request('/work/'+workId,'GET',undefined,strangerAuth)).status,404);
   assert.equal((await request(`${base}/${job.id}/artifacts/0`,'GET',undefined,employeeAuth)).status,404);
   const artifacts=await ok(`${base}/${job.id}/artifacts`,'GET',undefined,owner);assert.equal(artifacts.artifacts.length,input.files.length);
   for(const [i,artifact] of artifacts.artifacts.entries()){const response=await request(`${base}/${job.id}/artifacts/${i}`,'GET',undefined,owner);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(input.files.find(f=>f.name===artifact.name).base64,'base64'));}
   assert.equal((await ok(`${base}/${job.id}/history`,'GET',undefined,owner)).records.length,3);
   const archive=await ok('/exports','POST',{idempotencyKey:'attachment-history'},owner,201);
   let manifest;
   for (let i=0; i<8; i++) {
    manifest=await ok(`/exports/${archive.id}/advance`,'POST',{},owner);
    if (manifest.state==='ready') break;
   }
   assert.equal(manifest.state,'ready');
   const scanChunk=manifest.chunks.find(chunk=>chunk.kind==='attachment'&&chunk.attachmentId===ticketFile.id);
   assert.equal(scanChunk.fullSha256,ticketFile.sha256);
   const exported=await request(`/exports/${archive.id}/chunks/${scanChunk.ordinal}`,'GET',undefined,owner);
   assert.equal(exported.status,200);
   assert.equal(hash(Buffer.from(await exported.arrayBuffer())),ticketFile.sha256);
   const db=await h.db();for(const table of ['execution_grants','execution_plans','execution_outbox','work_intake_events','work_obligations'])assert.equal((await db.prepare(`SELECT count(*) n FROM ${table}`).first()).n,0,table+' must stay inert');
   console.log('PASS partial apply/restart/resume leaves one copy per saved ticket and conversation file, exact SHA-256 and original visibility through native downloads, exact retained artifacts and inert import');
   // Real native edit has no importer special case; undo must preserve it.
   await ok(`/work/${workId}/messages`,'POST',{body:'Later native private correction',visibility:'private',sourceMessageId:'native-after-import'},owner,201);
   let undo;for(let i=0;i<4;i++){undo=await request(`${base}/${job.id}/undo`,'POST',{},owner);if(undo.status!==200)break;assert.equal((await undo.json()).state,'undoing');}assert.equal(undo.status,409,await undo.clone().text());
   assert.ok((await ok('/work/'+workId,'GET',undefined,owner)).messages.some(m=>m.body==='Later native private correction'));
   const fresh={...input,account:'reversible-fixture'},freshReview=await ok(`${base}/dry-run`,'POST',{input:fresh},owner);
   const undoJob=await ok(base,'POST',{input:fresh,reviewedFingerprint:freshReview.fingerprint,operationKey:'undo-clean',acceptOmissions:true},owner,201);await complete(undoJob.id,owner);
   let undone;for(let i=0;i<5;i++){undone=await ok(`${base}/${undoJob.id}/undo`,'POST',{},owner);if(undone.state==='undone')break;}assert.equal(undone.state,'undone');assert.equal((await request('/work/'+freshReview.records[0].targets[0].id,'GET',undefined,owner)).status,404);
   const rollbackInput={...input,account:'rollback-fixture'},rollbackReview=await ok(`${base}/dry-run`,'POST',{input:rollbackInput},owner);
   const rollbackJob=await ok(base,'POST',{input:rollbackInput,reviewedFingerprint:rollbackReview.fingerprint,operationKey:'rollback-partial',acceptOmissions:true},owner,201);await ok(`${base}/${rollbackJob.id}/apply`,'POST',{},owner);
   const appliedWork=await ok('/work/'+rollbackReview.records[0].targets[0].id,'GET',undefined,owner);
   assert.ok(appliedWork.attachments.length>0);
   assert.equal((await ok(`${base}/${rollbackJob.id}/rollback`,'POST',{},owner)).state,'rolled_back');
   for (const file of appliedWork.attachments) assert.equal((await request('/attachments/'+file.id,'GET',undefined,owner)).status,404);
   console.log('PASS conflict-safe undo preserves later native edits; unchanged import undo and partial rollback remove only owned data');
   // A foreign tenant is a D1 fixture of existing platform identities, not an application mock.
   const foreignUser=await ok('/members','POST',{email:'foreign@example.test',name:'Foreign owner',password:'fixture foreign password',roles:['owner']},owner,201);
   const foreignWorkspace=crypto.randomUUID();await db.batch([db.prepare('INSERT INTO workspaces VALUES(?,?,?)').bind(foreignWorkspace,'Foreign',new Date().toISOString()),db.prepare('UPDATE memberships SET workspace_id=? WHERE user_id=?').bind(foreignWorkspace,foreignUser.id)]);
   const foreign=await login('foreign@example.test','fixture foreign password');assert.equal((await request(`${base}/${job.id}`,'GET',undefined,foreign)).status,404);assert.equal((await request('/work/'+workId,'GET',undefined,foreign)).status,404);
   assert.equal((await request('/attachments/'+replyFile.id,'GET',undefined,foreign)).status,404);
   const invalidMapping={...input,identities:{'alex@example.test':foreignUser.id}};assert.equal((await request(`${base}/dry-run`,'POST',{input:invalidMapping},owner)).status,422);
   const peerBytes=await readFile('tests/adoption/fixtures/freshservice/ticket-103.json');
   const peerInput={account:'unrelated-peer',files:[{name:'ticket-103.json',format:'ticket-json',base64:peerBytes.toString('base64')}]};
   const peerReview=await ok(`${base}/dry-run`,'POST',{input:peerInput},owner),peerJob=await ok(base,'POST',{input:peerInput,reviewedFingerprint:peerReview.fingerprint,operationKey:'peer',acceptOmissions:true},owner,201);
   const erased=await ok('/adoption/erase','POST',{identity:'alex@example.test'},owner);assert.ok(!erased.pendingDomains.includes('freshservice-import'),JSON.stringify(erased));
   assert.equal((await request('/session','GET',undefined,employeeAuth)).status,401);
   const after=await snapshot();assert.ok(!after.includes('PRIVATE diagnostic'),'Private source remains after erasure');assert.ok(!after.includes('Public update: a replacement dock'),'Retained original still contains erased source');
   assert.equal((await request(`${base}/${job.id}/artifacts/0`,'GET',undefined,owner)).status,410);
   for (const file of [privateFile,replyFile,ticketFile]) {
    assert.equal((await request('/attachments/'+file.id,'GET',undefined,owner)).status,404);
    assert.equal(await db.prepare('SELECT 1 FROM work_attachment_bytes WHERE attachment_id=?').bind(file.id).first(),null);
   }
   const replay=await request(`${base}/dry-run`,'POST',{input},owner);assert.ok([409,422].includes(replay.status),await replay.clone().text());
   // A retained pre-bridge session has no issued version proof and cannot
   // authorize the owner; a fresh sign-in retains access to the same import.
   const legacy=await login('owner@example.test','fixture owner password');
   const legacyHash=createHash('sha256').update(legacy.Cookie.slice('linen_session='.length)).digest('hex');
   await db.prepare('DELETE FROM platform_auth_session_proofs WHERE session_id IN (SELECT id FROM sessions WHERE token_hash=?)').bind(legacyHash).run();
   await ok('/members/'+me.principal.userId,'PATCH',{roles:['owner'],active:true},steward);
   assert.equal((await request('/session','GET',undefined,owner)).status,401);
   assert.equal((await request('/session','GET',undefined,legacy)).status,401);
   owner=await login('owner@example.test','fixture owner password');
   await complete(peerJob.id,owner);const peerRead=await ok('/work/'+peerReview.records[0].targets[0].id,'GET',undefined,owner);assert.equal(peerRead.work.title,'Unrelated printer history');
   const peerArtifact=await request(`${base}/${peerJob.id}/artifacts/0`,'GET',undefined,owner);assert.equal(peerArtifact.status,200);assert.deepEqual(Buffer.from(await peerArtifact.arrayBuffer()),peerBytes);
   assert.equal((await ok(`${base}/${peerJob.id}/undo`,'POST',{},owner)).state,'undone');
   console.log('PASS tenant/mapped-identity denial and native adoption erasure removes retained custody, withdraws originals and rejects unsanitized replay');
   console.log('PASS unrelated saved-ticket JSON job retains exact original through erasure, resumes into native work and remains undoable');
   console.log('PASS unproved legacy session denied; freshly authenticated owner resumes, reads retained bytes and undoes');
   // An erased person can appear only in attachment metadata on someone else's ticket.
   const attachmentIdentity = 'filename-only@example.test';
   const evidence = Buffer.from('Synthetic evidence for attachment metadata erasure');
   const metadataInput = {account:'attachment-metadata',files:[
    {name:'ticket-105.json',format:'ticket-json',base64:jsonBytes({ticket:{...ticket.ticket,id:105,attachments:[
     {id:905,name:`${attachmentIdentity}.txt`,content_type:'text/plain',size:evidence.length},
    ]}})},
    {name:'saved-evidence.txt',format:'attachment-file',ticketId:'105',attachmentId:'905',base64:evidence.toString('base64')},
   ]};
   const metadataReview=await ok(`${base}/dry-run`,'POST',{input:metadataInput},owner);
   const metadataWork=metadataReview.records[0].targets[0].id;
   const metadataJob=await ok(base,'POST',{input:metadataInput,reviewedFingerprint:metadataReview.fingerprint,operationKey:'metadata-erasure',acceptOmissions:true},owner,201);
   await complete(metadataJob.id,owner);
   const [metadataFile]=(await ok('/work/'+metadataWork,'GET',undefined,owner)).attachments;
   await checkDownload(metadataFile,evidence,owner);
   const metadataCopy=structuredClone(metadataInput);
   metadataCopy.account='another-source-account';
   const neutralTicket=JSON.parse(Buffer.from(metadataCopy.files[0].base64,'base64'));
   neutralTicket.ticket.attachments[0].name='archive-copy.txt';
   metadataCopy.files[0].base64=jsonBytes(neutralTicket);
   const copyReview=await ok(`${base}/dry-run`,'POST',{input:metadataCopy},owner);
   const copyJob=await ok(base,'POST',{input:metadataCopy,reviewedFingerprint:copyReview.fingerprint,operationKey:'renamed-copy',acceptOmissions:true},owner,201);
   await complete(copyJob.id,owner);
   const [copyFile]=(await ok('/work/'+copyReview.records[0].targets[0].id,'GET',undefined,owner)).attachments;
   await checkDownload(copyFile,evidence,owner);
   const metadataErasure=await ok('/adoption/erase','POST',{identity:attachmentIdentity},owner);
   assert.ok(!metadataErasure.pendingDomains.includes('freshservice-import'),JSON.stringify(metadataErasure));
   for (const file of [metadataFile,copyFile]) {
    assert.equal((await request('/attachments/'+file.id,'GET',undefined,owner)).status,404);
    assert.equal(await db.prepare('SELECT 1 FROM work_attachment_bytes WHERE attachment_id=?').bind(file.id).first(),null);
   }
   for (const job of [metadataJob,copyJob]) {
    const originals=await ok(`${base}/${job.id}/artifacts`,'GET',undefined,owner);
    assert.ok(originals.artifacts.every(file=>file.status==='unavailable'));
   }
   const metadataReplay={...metadataCopy,account:'renamed-source-account'};
   const blockedReplay = await request(`${base}/dry-run`,'POST',{input:metadataReplay},owner);
   assert.equal(blockedReplay.status,409);
   assert.equal((await blockedReplay.json()).error.code,'attachment_erased');
   assert.equal((await request(`${base}/dry-run`,'POST',{input:metadataReplay},foreign)).status,200);
   console.log('PASS erasure withdraws byte-identical files and linked originals, and blocks a renamed replay only in the affected workspace');
   await ticketMiningChecks({ok,request,owner,employeeAuth:strangerAuth,otherOwnerAuth:steward,db});
   await snipeitImportChecks({ok,request,login,owner,snapshot});
   await serviceNowImportChecks({ok,request,owner,snapshot,db});
   await jiraImportChecks({ok,request,owner,foreign,employee:strangerAuth,db});
   await lightweightImportChecks({ok,request,login,owner,steward,snapshot,db,h});
   owner=await login('owner@example.test','fixture owner password');
   await jiraJsonImportChecks({ok,request,owner,employee:strangerAuth,foreign,snapshot,h});
  }finally{await h.close();}
}

async function serviceDeskPlusChecks() {
  const origin = 'http://localhost';
  const base = '/adoption/servicedesk-plus-imports';
  const file = await readFile(new URL('./fixtures/servicedesk-plus/requests.csv', import.meta.url), 'utf8');
  const input = {
    account: 'northwind-it',
    timezone: 'UTC',
    files: [{ name: 'requests.csv', format: 'tickets-csv', base64: Buffer.from(file).toString('base64') }],
  };
  const harness = await importHarness();

  function request(path, method, body, auth) {
    return harness.fetch(origin + '/api/v1' + path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...auth },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function ok(path, method, body, auth, status = 200) {
    const response = await request(path, method, body, auth);
    assert.equal(response.status, status, `${path}: ${await response.clone().text()}`);
    return response.json();
  }

  async function signIn(path, credentials, status) {
    const response = await request(path, 'POST', credentials);
    assert.equal(response.status, status, await response.clone().text());
    const Cookie = response.headers.get('set-cookie').split(';')[0];
    const session = await ok('/session', 'GET', undefined, { Cookie });
    return { Cookie, 'X-Linen-CSRF': session.csrfToken };
  }

  async function complete(id, auth, maxRequests = 13) {
    for (let i = 0; i < maxRequests; i++) {
      const result = await ok(`${base}/${id}/resume`, 'POST', {}, auth);
      if (result.state === 'completed') return;
    }
    assert.fail('The import did not complete within its source record count');
  }

  try {
    await harness.start();
    const owner = await signIn('/setup', {
      email: 'owner@example.test', name: 'Owner', password: 'fixture owner password', workspaceName: 'Northwind',
    }, 201);
    const member = async (name, email, role) => {
      const password = 'fixture member password';
      const { id } = await ok('/members', 'POST', { name, email, password, roles: [role] }, owner, 201);
      return { id, login: () => signIn('/login', { email, password }, 200) };
    };
    const employee = await (await member('María Núñez', 'maria@example.test', 'employee')).login();
    const operator = await (await member('Operator', 'operator@example.test', 'operator')).login();
    const otherOwner = await member('Other owner', 'other@example.test', 'owner');
    let db = await harness.db();
    const otherWorkspace = crypto.randomUUID();
    await db.batch([
      db.prepare('INSERT INTO workspaces VALUES(?,?,?)').bind(otherWorkspace, 'Other company', new Date().toISOString()),
      db.prepare('UPDATE memberships SET workspace_id=? WHERE user_id=?').bind(otherWorkspace, otherOwner.id),
    ]);
    const other = await otherOwner.login();
    const dryRun = base + '/dry-run';
    const count = async table => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n;

    const review = await ok(dryRun, 'POST', { input }, { ...owner, 'X-Test-Read-Only': '1' });
    assert.equal(review.counts.input, 13);
    assert.equal(review.counts.duplicates, 1);
    assert.equal(review.counts.effects, 12);
    assert.equal(review.counts.rejected, 0);
    assert.equal(await count('work_records'), 0);
    assert.equal(await count('ik_jobs'), 0);
    assert.ok(review.diagnostics.some(d => d.code === 'DUPLICATE_SOURCE' && d.sourceId === 'IT-5102' && d.location.row === 14));
    assert.ok(review.records.find(row => row.sourceId === 'IT-5102').omissions.some(o => o.field === 'Last Updated Time'));
    assert.ok(review.records[0].omissions.some(o => o.field === 'Priority'));
    assert.equal((await request(dryRun, 'POST', { input }, employee)).status, 403);

    const changedFile = text => ({
      ...input, files: [{ ...input.files[0], base64: Buffer.from(text).toString('base64') }],
    });
    const alternateHeaders = changedFile(file.replace(/^ID,/, 'Request ID,').replace(',Created Time,', ',Created Date,'));
    const alternateReview = await ok(dryRun, 'POST', { input: alternateHeaders }, owner);
    assert.deepEqual(alternateReview.records.map(r => r.targets), review.records.map(r => r.targets));
    const minimal = 'ID,Request ID,Subject,Status,Created Time,Created Date\r\n'
      + ',5101,VPN issue,Resolved,,"Nov 2, 2026 12:05 AM"\r\n';
    const minimalReview = await ok(dryRun, 'POST', { input: changedFile('\uFEFF' + minimal) }, owner);
    assert.equal(minimalReview.records[0].sourceId, '5101');
    assert.ok(minimalReview.records[0].omissions.some(o => o.field === 'Description'));
    const unusualRequester = changedFile(file.replace('María Núñez,Samir', 'constructor,Samir'));
    assert.equal((await ok(dryRun, 'POST', { input: unusualRequester }, owner)).counts.effects, 12);
    for (const [badFile, message] of [
      [file.replace('Nov 2, 2026 12:05 AM', 'Feb 30, 2026 12:05 AM'), /CSV record 2: Invalid Created Time calendar date/],
      [file.replace('Nov 2, 2026 12:15 PM', 'Nov 1, 2026 12:15 PM'), /CSV record 2: Last Updated Time precedes/],
      [file.replace('5103,Replace damaged USB-C dock', '5103,'), /CSV record 4: Subject/],
      [minimal.replace(',5101,', '5102,5101,'), /CSV record 2: ID and Request ID disagree/],
      [minimal.replace('Resolved,,', 'Resolved,"Nov 3, 2026 12:05 AM",'), /CSV record 2: Created Time and Created Date disagree/],
    ]) {
      const response = await request(dryRun, 'POST', { input: changedFile(badFile) }, owner);
      assert.equal(response.status, 422);
      assert.match((await response.json()).error.message, message);
    }
    const lastDuplicate = file.lastIndexOf('Provision access');
    const conflict = changedFile(file.slice(0, lastDuplicate) + file.slice(lastDuplicate).replace('Provision access', 'Revoke access'));
    const rejected = await request(dryRun, 'POST', { input: conflict }, owner);
    assert.equal(rejected.status, 422);
    assert.match((await rejected.json()).error.message, /CSV record 14: Request ID IT-5102 conflicts/);
    assert.equal((await request(dryRun, 'POST', { input: { ...input, timezone: 'America/Chicago' } }, owner)).status, 422);

    const body = {
      input, reviewedFingerprint: review.fingerprint, operationKey: 'sdp-northwind-nov', acceptOmissions: true,
    };
    assert.equal((await request(base, 'POST', { ...body, acceptOmissions: false }, owner)).status, 422);
    assert.equal((await request(base, 'POST', body, other)).status, 409, 'A foreign owner cannot use this review');
    const job = await ok(base, 'POST', body, owner, 201);
    const partial = await ok(`${base}/${job.id}/resume`, 'POST', {}, owner);
    assert.equal(partial.state, 'applying');
    assert.equal(partial.checkpoint, 1);
    await harness.stop();
    await harness.start();
    db = await harness.db();
    await complete(job.id, owner);
    assert.equal((await ok(base, 'POST', body, owner, 201)).id, job.id);

    const idFor = sourceId => review.records.find(row => row.sourceId === sourceId).targets[0].id;
    const incidentId = idFor('5101');
    const incident = await ok('/work/' + incidentId, 'GET', undefined, owner);
    assert.deepEqual(JSON.parse(incident.work.context_json), {
      importedFrom: 'servicedesk-plus', sourceTicketId: '5101', sourceStatus: 'Resolved', historyOnly: true,
    });
    assert.equal(incident.work.title, 'VPN says "denied", then reconnects');
    assert.equal(incident.work.kind, 'incident');
    assert.equal(incident.work.created_at, '2026-11-02T00:05:00.000Z');
    assert.equal(incident.work.updated_at, '2026-11-02T12:15:00.000Z');
    assert.equal(incident.work.state, 'paused');
    assert.equal(incident.work.sensitivity, 'restricted');
    assert.equal(incident.work.assignee_id, null);
    assert.equal(incident.messages[0].body, 'I can connect from home, but the client says "denied" after sleep.\nReproduced on Wi-Fi and Ethernet.');
    const access = await ok('/work/' + idFor('IT-5102'), 'GET', undefined, owner);
    assert.equal(access.work.kind, 'request');
    assert.equal(access.work.updated_at, access.work.created_at);
    const unicode = await ok('/work/' + idFor('5109'), 'GET', undefined, owner);
    assert.equal(unicode.work.title, 'New laptop, Québec office');
    assert.equal(await count('work_records'), 12);
    assert.equal(await count('execution_plans'), 0);
    assert.equal(await count('execution_outbox'), 0);
    assert.equal(await count('work_intake_events'), 0);

    const original = `${base}/${job.id}/artifacts/0`;
    const originalResponse = await request(original, 'GET', undefined, owner);
    assert.equal(originalResponse.status, 200);
    assert.equal(originalResponse.headers.get('cache-control'), 'private, no-store');
    assert.equal(await originalResponse.text(), file);
    const history = `${base}/${job.id}/history`;
    assert.equal((await ok(history, 'GET', undefined, owner)).records.length, 12);
    for (const auth of [employee, operator, other]) {
      assert.equal((await request('/work/' + incidentId, 'GET', undefined, auth)).status, 404);
      assert.equal((await request(original, 'GET', undefined, auth)).status, 404);
      assert.equal((await request(history, 'GET', undefined, auth)).status, 404);
      assert.equal((await request(`${base}/${job.id}/resume`, 'POST', {}, auth)).status, 404);
    }
    const custodyReads = (await db.prepare(`
      SELECT workspace_id, actor_id, action, detail_json FROM audit_events
      WHERE target=? AND action LIKE 'adoption.saved-ticket.%' ORDER BY action
    `).bind(job.id).all()).results;
    assert.deepEqual(custodyReads, [
      { workspace_id: job.destination, actor_id: job.principalId, action: 'adoption.saved-ticket.artifact.download', detail_json: '{"ordinal":0}' },
      { workspace_id: job.destination, actor_id: job.principalId, action: 'adoption.saved-ticket.history.read', detail_json: '{}' },
    ]);
    const repeat = await ok(base, 'POST', { ...body, operationKey: 'sdp-northwind-repeat' }, owner, 201);
    await complete(repeat.id, owner);
    assert.equal(await count('work_records'), 12, 'A new operation cannot duplicate the same source rows');
    assert.deepEqual(await ok('/work/' + incidentId, 'GET', undefined, owner), incident);
    const overlapping = changedFile(file.replace(/IT-5102,Provision access.*\n$/, ''));
    const overlap = await request(dryRun, 'POST', { input: overlapping }, owner);
    assert.equal(overlap.status, 409);
    assert.equal((await overlap.json()).error.code, 'servicedesk_plus_batch_overlap');
    const otherReview = await ok(dryRun, 'POST', { input }, other);
    assert.notEqual(otherReview.records[0].targets[0].id, review.records[0].targets[0].id);
    const otherJob = await ok(base, 'POST', { ...body, reviewedFingerprint: otherReview.fingerprint }, other, 201);
    await complete(otherJob.id, other);
    assert.equal(await count('work_records'), 24);
    for (const row of otherReview.records) {
      const target = '/work/' + row.targets[0].id;
      assert.equal((await request(target, 'GET', undefined, owner)).status, 404);
      assert.equal((await request(target, 'GET', undefined, other)).status, 200);
    }

    const privateCsv = 'ID,Subject,Status,Created Time,Description\n'
      + '6001,Account follow-up,Resolved,"Nov 1, 2026 12:00 PM",Contact former.user@example.test.\n';
    const privateInput = changedFile(privateCsv);
    const privateReview = await ok(dryRun, 'POST', { input: privateInput }, owner);
    const privateJob = await ok(base, 'POST', {
      ...body, input: privateInput, reviewedFingerprint: privateReview.fingerprint, operationKey: 'sdp-erasure',
    }, owner, 201);
    await complete(privateJob.id, owner);
    const erasure = await ok('/adoption/erase', 'POST', { identity: 'former.user@example.test' }, owner);
    assert.ok(!erasure.pendingDomains.includes('freshservice-import'), JSON.stringify(erasure));
    assert.equal((await request(`${base}/${privateJob.id}/artifacts/0`, 'GET', undefined, owner)).status, 410);
    const privateWork = await ok('/work/' + privateReview.records[0].targets[0].id, 'GET', undefined, owner);
    assert.ok(!JSON.stringify(privateWork).includes('former.user@example.test'));
    const replay = { ...changedFile(privateCsv.replace('former.user', 'FORMER.USER')), account: 'another-desk' };
    const erased = await request(dryRun, 'POST', { input: replay }, owner);
    assert.equal(erased.status, 409);
    assert.equal((await erased.json()).error.code, 'identity_erased');
    assert.equal((await ok(dryRun, 'POST', { input: replay }, other)).counts.effects, 1);
    const largeBatch = 'ID,Subject,Status,Created Time\n' + Array.from({ length: 100 }, (_, index) =>
      `${7000 + index},Batch request ${index},Open,"Nov 1, 2026 12:00 PM"\n`).join('');
    const largeInput = changedFile(largeBatch);
    const largeReview = await ok(dryRun, 'POST', { input: largeInput }, other);
    assert.equal(largeReview.counts.effects, 100);
    const oversized = changedFile(largeBatch + '7100,Too many rows,Open,"Nov 1, 2026 12:00 PM"\n');
    assert.equal((await request(dryRun, 'POST', { input: oversized }, other)).status, 422);
    const largeJob = await ok(base, 'POST', {
      ...body, input: largeInput, reviewedFingerprint: largeReview.fingerprint, operationKey: 'sdp-max-batch',
    }, other, 201);
    await complete(largeJob.id, other, 100);
    assert.equal((await ok(`${base}/${largeJob.id}`, 'GET', undefined, other)).checkpoint, 100);
    assert.equal(await count('work_records'), 125);
    console.log('PASS ServiceDesk Plus Requests CSV review, quoted text and dates, duplicate handling, restart, inert work, tenant isolation and erased-content replay refusal');
  } finally {
    await harness.close();
  }
}

switch (process.argv[2]) {
  case 'servicedesk-plus': await serviceDeskPlusChecks(); break;
  default: await freshserviceChecks();
}
