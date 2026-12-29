import assert from 'node:assert/strict'
import {test} from 'node:test'
import {agentRpc} from './agent-door-fixture.mjs'
import {startBaseAuthServer} from './base-auth-server.mjs'
import {ticketClient} from './mcp-tools-cases.mjs'

export async function ticketSearchJourney() {
 const server=await startBaseAuthServer()
 try { await searchCases(server) }
 finally { await server.close() }
}

async function searchCases(server) {
 const {request,secret,policyFixture}=server
 let db=server.db
 const claim=await request('/auth/bootstrap',{method:'POST',body:{token:secret,displayName:'Repair desk'}})
 assert.equal(claim.status,303)
 const cookie=claim.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')
 assert.equal((await request('/setup',{method:'POST',cookie,body:'confirm=yes',headers:{'content-type':'application/x-www-form-urlencoded'}})).status,303)
 const session=await (await request('/api/v1/session',{cookie})).json()
 const api=async(path,body)=>{
  const response=await request('/api/v1'+path,{method:body?'POST':'GET',body,cookie,headers:{'X-Linen-CSRF':session.csrfToken}})
  assert.ok(response.ok,path+' status '+response.status)
  return response.json()
 }
 await policyFixture.adopt(request)
 const ownerAccess=await policyFixture.bindOwner(request)
 const hardware=await api('/work-groups',{name:'Hardware'})
 const other=await api('/work-groups',{name:'Optics bench'})
 const bot=await api('/automation-principals',{name:'Repair queue',idempotencyKey:'repair-queue'})
 const queue=await api('/mcp-credentials',{principalId:bot.id,name:'Repair queue',groupIds:[hardware.id],
  scopes:['work.read'],tools:['work.search'],expiresAt:new Date(Date.now()+3600000).toISOString()})
 const {tool}=ticketClient(agentRpc(request))
 // A signed person read and the queue grant reach different branches of the same published tool.
 const person=async(name,args)=>tool(await ownerAccess(),name,args)
 const read=workId=>person('linen.tickets.read',{action:'get',workId})
 const search=(query,offset=0)=>person('linen.tickets.search',{query,offset,limit:1})
 const queueSearch=query=>tool(queue.secret,'linen.tickets.search',{query})
 const ids=page=>page.items.map(row=>row.id)
 const pageOf=page=>({ids:ids(page),total:page.total,nextOffset:page.nextOffset})
 const file=async(title,body)=>{
  const row=await api('/work',{title,body,kind:'incident',deduplicationKey:crypto.randomUUID()})
  return api('/work/'+row.id+'/group',{groupId:hardware.id,revision:row.revision})
 }
 const a=await file('Desk lamp','Amber coupler fitted to the lamp.')
 const repair='Amber coupler replaced. Image stable on both inputs.'
 const b=await file('Projection screen revision check',repair)
 const c=await file('Conference display','Amber coupler tested with two displays.')

 const {workspaceId,userId}=session.principal
 await test('Person search matches visible text and excludes field names and private notes by others',async()=>{
  await db.prepare("INSERT INTO work_messages VALUES(?,?,?,?,'private',?,'internal',?)")
   .bind(crypto.randomUUID(),workspaceId,a.id,bot.id,'Calibrated with a private test pattern.',a.updated_at).run()
  assert.deepEqual(pageOf(await queueSearch('private test pattern')),{ids:[a.id],total:1,nextOffset:null})
  for(const query of ['actorKind','custom_fields',other.name,'private test pattern'])
   assert.deepEqual(pageOf(await search(query)),{ids:[],total:0,nextOffset:null},query)
  assert.deepEqual(pageOf(await search('revision')),{ids:[b.id],total:1,nextOffset:null})
  assert.equal((await read(a.id)).messages.length,1)
 })

 // Bulk fixture for the unrelated requests. The three repairs go through the native API.
 const updatesAfter=(row,count)=>Array.from({length:count},(_,i)=>new Date(Date.parse(row.updated_at)+i+1).toISOString())
 const shift=async times=>{
  await db.prepare(`INSERT INTO work_records(id,workspace_id,requester_id,beneficiary_id,kind,title,created_at,updated_at,dedup_key)
    SELECT 'desk-'||key,?,?,?,'request','Unrelated request '||key,?,value,'desk-'||key FROM json_each(?) WHERE true
    ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,revision=revision+1`)
    .bind(workspaceId,userId,userId,times[0],JSON.stringify(times)).run()
 }
 const checkRank=async(count,rank)=>{
  const {results}=await db.prepare('SELECT id,updated_at FROM work_records ORDER BY updated_at DESC').all()
  assert.equal(results.length,count)
  assert.equal(new Set(results.map(row=>row.updated_at)).size,count)
  assert.equal(results[rank-1].id,b.id)
  const dashboard=await api('/work')
  assert.deepEqual(ids(dashboard),results.slice(0,200).map(row=>row.id))
 }
 // Place 198 later updates ahead of C, B, A and leave one older request to advance.
 await shift([new Date(Date.parse(a.updated_at)-1).toISOString(),...updatesAfter(c,198)])
 await checkRank(202,200)
 const before=await search('image stable')
 const original=await read(b.id)
 await api('/work/desk-0/group',{groupId:hardware.id,revision:1})
 await checkRank(202,201)

 await test('A single repair remains searchable when an unrelated update moves it from 200 to 201',async()=>{
  const expected={ids:[b.id],total:1,nextOffset:null}
  assert.deepEqual(pageOf(before),expected)
  assert.deepEqual(before.items[0],original)
  assert.equal(original.revision,2)
  assert.deepEqual(pageOf(await queueSearch('image stable')),expected)
  assert.deepEqual(await read(b.id),original)
  const after=await search('image stable')
  assert.deepEqual(pageOf(after),expected)
  assert.deepEqual(after.items[0],original)
  assert.equal(original.messages[0].body,repair)
 })
 const checkPages=async expected=>{
  let offset=0
  for(const [i,id] of expected.entries()) {
   const page=await search('Amber coupler',offset)
   assert.deepEqual(pageOf(page),{ids:[id],total:expected.length,nextOffset:i+1===expected.length?null:i+1})
   assert.deepEqual(await read(page.items[0].id),page.items[0])
   offset=page.nextOffset
  }
 }
 await test('All three matching repairs contribute to totals and continuation, in update order',async()=>{
  assert.deepEqual(pageOf(await queueSearch('Amber coupler')),{ids:[a.id,b.id,c.id],total:3,nextOffset:null})
  await checkPages([c.id,b.id,a.id])
 })
 await test('The changed repair is still found and opened after 200 later updates and a Worker restart',async()=>{
  const moved=await api('/work/'+b.id+'/group',{groupId:other.id,revision:original.revision})
  const current=await read(b.id)
  assert.equal(current.revision,original.revision+1)
  assert.deepEqual(current.group,{id:other.id,label:other.name})
  assert.deepEqual(current.messages,original.messages)
  assert.deepEqual(pageOf(await queueSearch('image stable')),{ids:[],total:0,nextOffset:null})
  await shift(updatesAfter(moved,200))
  db=await server.restart()
  await checkRank(203,201)
  for(const query of ['image stable',other.name]) {
   const found=await search(query)
   assert.deepEqual(pageOf(found),{ids:[b.id],total:1,nextOffset:null})
   assert.deepEqual(found.items[0],current)
   assert.deepEqual(await read(found.items[0].id),current)
  }
  await checkPages([b.id,c.id,a.id])
  assert.deepEqual(pageOf(await person('linen.tickets.read',{action:'list',groupId:other.id})),{ids:[b.id],total:1,nextOffset:null})
 })
 await test('A thousand tickets are searched to the oldest one in few database calls, with a true total',async()=>{
  const latest=await db.prepare('SELECT max(updated_at) updated_at FROM work_records').first()
  await shift(updatesAfter(latest,1000))
  const limited=ticketClient(agentRpc((path,options)=>request(path,{...options,headers:{...options.headers,'x-test-d1-limit':'100'}})))
  const find=async(secret,query,offset)=>pageOf(await limited.tool(secret,'linen.tickets.search',{query,offset,limit:1}))
  const owner=await ownerAccess()
  assert.deepEqual(await find(owner,'Unrelated request',0),{ids:['desk-999'],total:1000,nextOffset:1})
  assert.deepEqual(await find(owner,'Unrelated request',999),{ids:['desk-0'],total:1000,nextOffset:null})
  assert.deepEqual(await find(owner,'image stable',0),{ids:[b.id],total:1,nextOffset:null})
  assert.deepEqual(await find(queue.secret,'Unrelated request',0),{ids:['desk-0'],total:1,nextOffset:null})
 })
 await test('Restricted records and HR records never contribute to person search totals',async()=>{
  const hr=await api('/departments',{name:'People',kind:'hr'})
  const record={title:'Privacy control',body:'Quartz shield replaced.'}
  const visible=await api('/work',{...record,deduplicationKey:crypto.randomUUID()})
  for(const scope of [{sensitivity:'restricted'},{sensitivity:'hr'},{departmentId:hr.id}])
   await api('/work',{...record,deduplicationKey:crypto.randomUUID(),...scope})
  assert.deepEqual(pageOf(await search('Quartz shield')),{ids:[visible.id],total:1,nextOffset:null})
 })
 assert.deepEqual(await db.prepare(`SELECT (SELECT count(*) FROM notification_deliveries) deliveries,
    (SELECT count(*) FROM execution_outbox) outbox`).first(),{deliveries:0,outbox:0})
}

if(import.meta.main) await ticketSearchJourney()
