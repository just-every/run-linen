import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { startBaseAuthServer } from '../platform/base-auth-server.mjs';

const directory = new URL('./fixtures/freshservice/northstar/', import.meta.url);
const base = '/adoption/freshservice-imports';
const account = 'northstar-fabrication';
const samples = [2001,2002,2003,2004,2005];
const expected = {
  requester:{input:157,carried:153,notCarried:4},
  agent:{input:8,carried:8,notCarried:0},
  ticket:{input:164,carried:160,notCarried:4},
  conversation:{input:23,carried:20,notCarried:3},
  attachment:{input:3,carried:0,notCarried:3},
  asset:{input:12,carried:0,notCarried:12},
  group:{input:3,carried:0,notCarried:3},
  department:{input:4,carried:0,notCarried:4},
  serviceItem:{input:5,carried:0,notCarried:5},
};
const rosterFile = name => name.startsWith('agents') || name.startsWith('requesters-');
function format(name) {
  if (name.startsWith('archived-ticket-')) return 'archived-ticket-json';
  if (name.startsWith('ticket-')) return 'ticket-json';
  return name.replace(/-(?:\d+|page-\d+|spam|deleted)?\.json$|\.json$/,'')+'-json';
}
const files = await Promise.all((await readdir(directory)).filter(name=>name.endsWith('.json')).sort().map(async name=>{
  const bytes=await readFile(new URL(name,directory)), ticketId=/^conversations-(\d+)\.json$/.exec(name)?.[1];
  return { file:{name,format:format(name),base64:bytes.toString('base64'),...(ticketId?{ticketId}:{})}, data:JSON.parse(bytes) };
}));
const roster = {account,files:files.map(row=>row.file).filter(file=>rosterFile(file.name))};
const history = files.map(row=>row.file).filter(file=>!rosterFile(file.name));
const elapsed = start => Math.round(performance.now()-start);
const statusLabels = {2:'Open',3:'Pending',4:'Resolved',5:'Closed'};

export async function moveNorthstar({owner, customerFor, inventory, beforeCustomer, browserCheck}) {
  const timing = {};
  let start = performance.now();
  const before = await inventory();
  const people = await owner(`${base}/people/dry-run`,roster);
  assert.deepEqual(await inventory(),before,'Roster dry run changed native state');
  const peopleApply = {...roster,reviewedFingerprint:people.fingerprint,provisionMembers:true,acceptOmissions:true};
  const applied = await owner(`${base}/people`,peopleApply);
  assert.deepEqual(applied.receipt,people.receipt);
  timing.peopleMs=elapsed(start);
  assert.equal(applied.created,160,'The current owner should be reused');
  const nativeRoster=await owner('/members');
  assert.equal(nativeRoster.length,161);
  assert.equal(nativeRoster.filter(member=>member.active).length,158);
  for (const [sourceKey,userId] of Object.entries(applied.receipt.ticketIdentities)) {
    const row=files.flatMap(({data})=>data.agents??data.requesters??[]).find(item=>`user:${item.id}`===sourceKey);
    const member=nativeRoster.find(member=>member.id===userId);
    assert.equal(member.name,[row.first_name,row.last_name].join(' '));
    assert.equal(member.email,row.email??row.primary_email);
    assert.equal(member.active,1);
    assert.deepEqual(JSON.parse(member.roles_json),row.id===1001?['owner']:['employee']);
  }
  assert.equal(applied.receipt.losses.length,4);
  assert.ok(applied.receipt.losses.every(loss=>loss.sourceId&&loss.reason));

  start=performance.now();
  const input={account,files:history,identities:applied.receipt.ticketIdentities};
  const afterPeople=await inventory();
  const tickets=await owner(`${base}/dry-run`,{input});
  assert.deepEqual(await inventory(),afterPeople,'Ticket dry run changed native state');
  timing.ticketDryRunMs=elapsed(start);
  assert.deepEqual({...people.receipt.entities,...tickets.receipt.entities},expected);
  for(const [entity,count] of Object.entries(tickets.receipt.entities)){
    assert.equal(count.input,count.carried+count.notCarried);
    assert.equal(tickets.receipt.losses.filter(loss=>loss.entity===entity&&loss.sourceId&&loss.reason).length,count.notCarried);
  }
  for (const id of ['2161','2162','2163']) assert.ok(tickets.receipt.losses.some(loss=>loss.sourceId===id));
  const overlapping = tickets.receipt.losses.filter(loss=>loss.entity==='conversation' && loss.sourceId==='20020');
  assert.equal(overlapping.length,1);
  assert.deepEqual(overlapping[0].location,{artifact:'conversations-2002.json',row:3});
  const create={input,reviewedFingerprint:tickets.fingerprint,operationKey:'northstar-rehearsal-v1',acceptOmissions:true};
  start=performance.now();
  const job=await owner(base,create,201);
  let state=job;
  while(state.state!=='completed'){
    const next=await owner(`${base}/${job.id}/resume`,{});
    assert.ok(next.checkpoint>state.checkpoint,`Import did not advance at checkpoint ${state.checkpoint}`);
    state=next;
  }
  const completed=await owner(`${base}/${job.id}/receipt`);
  assert.deepEqual(completed,tickets.receipt);
  const artifacts=await owner(`${base}/${job.id}/artifacts`);
  for (const name of ['assets.json','groups.json','departments.json','service-items.json']) {
    assert.ok(!artifacts.artifacts.some(artifact=>artifact.name===name),'Report-only source bytes must stay with the owner');
  }
  timing.ticketApplyMs=elapsed(start);

  start=performance.now();
  const after=await inventory();
  const rosterReplay=await owner(`${base}/people`,peopleApply);
  assert.equal(rosterReplay.created,0);
  assert.deepEqual(rosterReplay.receipt,applied.receipt);
  const repeated=await owner(`${base}/dry-run`,{input});
  assert.equal(repeated.fingerprint,tickets.fingerprint);
  const replay=await owner(base,create,201);
  assert.equal(replay.id,job.id);
  assert.deepEqual(await owner(`${base}/${job.id}/resume`,{}),state);
  assert.deepEqual(await inventory(),after,'Identical replay changed native state');
  timing.replayMs=elapsed(start);

  await beforeCustomer?.({after,applied,completed,tickets});
  start=performance.now();
  for(const sample of samples){
    const source=files.flatMap(({data})=>data.tickets??(data.ticket?[data.ticket]:[])).find(ticket=>ticket.id===sample);
    const notes=files.find(({file})=>file.ticketId===String(sample)).data.conversations;
    const nativeId=tickets.records.find(row=>row.sourceId===String(sample)).targets[0].id;
    const memberId=input.identities[`user:${source.requester_id}`];
    const customer=await customerFor(memberId);
    const expectedMessages = new Map([
      ['freshservice:description',{author:memberId,body:source.description_text,at:source.created_at,visibility:'public'}],
      ...notes.map(note=>[`freshservice:conversation:${note.id}`,{author:input.identities[`user:${note.user_id}`],body:note.body_text,at:note.created_at,visibility:note.private?'private':'public'}]),
    ]);
    for(const [api,isOwner] of [[owner,true],[customer,false]]){
      const native=await api('/work/'+nativeId);
      assert.equal(native.work.title,source.subject);
      assert.equal(native.work.kind,source.type==='Incident'?'incident':'request');
      assert.equal(native.work.requester_id,memberId);
      assert.equal(native.work.requester_name,nativeRoster.find(member=>member.id===memberId).name);
      assert.equal(native.work.created_at,new Date(source.created_at).toISOString());
      assert.equal(native.work.updated_at,new Date(source.updated_at).toISOString());
      assert.equal(JSON.parse(native.work.context_json).sourceStatus,String(source.status));
      assert.equal(native.work.state,'paused');
      assert.equal(native.work.assignee_id,null);
      assert.equal(native.attachments.length,0);
      const visible=[...expectedMessages].filter(([,message])=>isOwner||message.visibility==='public');
      assert.equal(native.messages.length,visible.length);
      const activity=await api(`/work/${nativeId}/activity`);
      for(const [key,expected] of visible){
        const message=native.messages.find(row=>row.source_key===key);
        assert.ok(message,`Missing message ${key}`);
        assert.equal(message.body,expected.body);
        assert.equal(message.author_id,expected.author);
        assert.equal(message.visibility,expected.visibility);
        assert.equal(message.created_at,new Date(expected.at).toISOString());
        const entry=activity.items.find(row=>row.id===message.id);
        assert.equal(entry.actor,nativeRoster.find(member=>member.id===expected.author).name);
      }
      await browserCheck?.({memberId:native.work.requester_id,nativeId,isOwner,source,visible,nativeRoster,status:statusLabels[source.status]??String(source.status)});
    }
  }
  timing.spotChecksMs=elapsed(start);
  return {counts:expected,timing,jobId:job.id,losses:[...people.receipt.losses,...completed.losses],samples};
}

async function suite() {
  const runtime=await startBaseAuthServer({ownerEmail:'owner@example.com'});
  const {request,key,secret,db}=runtime;
  const cookie = response => response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const nativeApi = async auth => {
    const response=await request('/api/v1/session',{cookie:auth});
    assert.equal(response.status,200);
    const {csrfToken}=await response.json();
    return async (path,body,status=200)=>{
      const result=await request('/api/v1'+path,{method:body?'POST':'GET',body,cookie:auth,headers:{'X-Linen-CSRF':csrfToken}});
      assert.equal(result.status,status,`${path}: ${result.status===status?'':await result.clone().text()}`);
      return result.json();
    };
  };
  const snapshotTables=['users','memberships','adoption_identity_map','audit_events','work_records','work_messages','work_attachments','ik_jobs','ik_batches','ik_provenance','execution_grants','execution_outbox','work_intake_events','platform_auth_links'];
  const inventory = async () => {
    const result=await db.batch(snapshotTables.map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)));
    const counts=Object.fromEntries(result.map((table,index)=>[snapshotTables[index],table.results.length]));
    return {...counts,digest:createHash('sha256').update(JSON.stringify(result.map(table=>table.results))).digest('hex')};
  };
  try{
    const boot=await request('/auth/bootstrap',{method:'POST',body:{token:secret,displayName:'Avery Calder',returnTo:'/setup'}});
    assert.equal(boot.status,303);
    const owner=await nativeApi(cookie(boot));
    const customerFor=async memberId=>{
      const response=await request('/auth/dev/enter?as='+memberId,{headers:{'x-rer-dev-key':key}});
      assert.equal(response.status,303,'Imported employee should already have an active native account');
      return nativeApi(cookie(response));
    };
    const receipt=await moveNorthstar({owner,customerFor,inventory,beforeCustomer:async ({after,applied})=>{
      assert.equal(after.work_records,160);
      assert.equal(after.work_messages-after.work_records,20);
      assert.equal(after.work_attachments,0);
      assert.equal(after.memberships,161);
      for(const table of ['execution_grants','execution_outbox','work_intake_events','platform_auth_links']) assert.equal(after[table],0);
      assert.equal(await(await request('/fixtures/mail')).text(),'','Import may not send mail');
      const customer=await customerFor(applied.receipt.ticketIdentities['user:1002']);
      await customer(`${base}/people/dry-run`,roster,403);
      const inactive=(await db.prepare('SELECT u.id,u.name,u.email FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.active=0 ORDER BY u.email').all()).results;
      const expectedInactive=files.flatMap(({data})=>data.agents??data.requesters??[]).filter(person=>!person.active).map(person=>({name:[person.first_name,person.last_name].join(' '),email:person.email??person.primary_email})).sort((a,b)=>a.email.localeCompare(b.email));
      assert.deepEqual(inactive.map(({id,...person})=>person),expectedInactive);
      assert.equal((await request('/auth/dev/enter?as='+inactive[0].id,{headers:{'x-rer-dev-key':key}})).status,409);
    }});
    console.log(JSON.stringify({counts:receipt.counts,timing:receipt.timing,samples:receipt.samples}));
    console.log('PASS Freshservice v2 move-in counts, native people without email, owner and employee history, and exact replay');
  } finally {await runtime.close();}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href) await suite();
