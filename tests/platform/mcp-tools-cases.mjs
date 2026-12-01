import assert from 'node:assert/strict'
import {ticketCall,ticketTools} from './agent-door-fixture.mjs'

// Public native sessions create the fixtures; SQL supplies a foreign workspace,
// commit races and storage postconditions, never replacement application paths.
export async function mcpToolCases({ownerApi,rpc,sql,bot,credential,grant,session,request,policyFixture}) {
 const check=(value,message)=>assert.ok(value,'API-003 '+message)
 const equal=(actual,expected,message)=>assert.deepEqual(actual,expected,'API-003 '+message)
 const quoted=value=>"'"+String(value).replaceAll("'","''")+"'"
 const value=async(promise,status=200)=>{const r=await promise;equal(r.status,status,'native route status');return r.value}
 const call=(secret,name,args={})=>rpc(secret,'tools/call',ticketCall(name,args))
 const toolResult=async(secret,name,args={})=>{
  const r=await call(secret,name,args);equal(r.status,200,'authenticated tool transport')
  equal(r.value.error,undefined,name+' succeeds');equal(r.value.result.isError,false,name+' has a usable result')
  return r.value.result
 }
 const tool=async(secret,name,args={})=>(await toolResult(secret,name,args)).structuredContent
 const ticketUri=(workId,workspaceId=session.principal.workspaceId)=>`linen://workspaces/${workspaceId}/tickets/${workId}`
 const resourceLinks=result=>result.content.filter(item=>item.type==='resource_link').map(item=>item.uri)
 const resource=async(secret,uri)=>{
  const {status,value}=await rpc(secret,'resources/read',{uri})
  equal(status,200,'ticket resource transport')
  equal(value.error,undefined,'ticket resource is readable')
  equal(value.result.contents.length,1,'ticket resource has one content item')
  const [content]=value.result.contents
  equal([content.uri,content.mimeType],[uri,'application/json'],'ticket resource identifies the linked JSON document')
  equal(content._meta?.['com.runeditrun/untrusted'],true,'ticket resource marks source text as untrusted')
  return JSON.parse(content.text)
 }
 const refused=async(secret,name,args,code)=>{
  const r=await call(secret,name,args);equal(r.status,200,'tool refusal uses protocol response')
  equal(r.value.error,undefined,'business refusal uses a tool result')
  equal(r.value.result.isError,true,name+' is refused')
  const error=r.value.result._meta['com.runeditrun/error']
  equal(error?.code,code,name+' refuses '+code);return error
 }
 const scopeRefused=async(secret,name,args)=>{
  const r=await call(secret,name,args);equal(r.status,403,'missing tool scope is refused before native execution')
  equal(r.value.error.data.code,'insufficient_scope',name+' requires its original scope')
 }
 const mint=async(patch={},api=ownerApi)=>value(api('/mcp-credentials',{...grant,...patch}),201)
 const discover=async secret=>(await rpc(secret)).value.result.tools.map(t=>t.name).sort()
 const nativeSession=async(email,password)=>{
  const login=await request('/api/v1/login',{method:'POST',body:{email,password}})
  equal(login.status,200,'native fixture login')
  const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')
  const response=await request('/api/v1/session',{cookie});equal(response.status,200,'native fixture session')
  const ownSession=await response.json()
  const raw=(path,{method='GET',body,headers={}}={})=>request('/api/v1'+path,{method,body,cookie,headers:{'X-Linen-CSRF':ownSession.csrfToken,...headers}})
  const api=async(path,body,method=body===undefined?'GET':'POST')=>{
   const r=await raw(path,{method,body});return {status:r.status,value:await r.json()}
  }
  return {api,raw}
 }
 const hardware=grant.groupIds[0]
 check(hardware,'main credential has an explicit Hardware queue grant')
 const network=await value(ownerApi('/work-groups',{name:'Network'}),201)
 const password='synthetic-API-003-native-fixture-password'
 const employee=await value(ownerApi('/members',{email:'mcp-queue-employee@example.test',name:'Hardware employee',password,roles:['employee']}),201)
 const employeeSession=await nativeSession('mcp-queue-employee@example.test',password)
 const issuer=await value(ownerApi('/members',{email:'mcp-issuing-owner@example.test',name:'Issuing owner',password,roles:['owner']}),201)
 const issuerSession=await nativeSession('mcp-issuing-owner@example.test',password)
 const groups=await value(ownerApi('/work-groups'))
 check(groups.items.every(g=>g.members.every(m=>m.userId!==bot.id)),'queue grant adds no group member or lead')
 const membersOf=async()=>(await sql(`SELECT group_id,user_id,lead FROM work_group_members WHERE workspace_id=${quoted(session.principal.workspaceId)} ORDER BY group_id,user_id`))
 const membersBefore=JSON.stringify(await membersOf())
 for(const lead of [false,true])
  equal((await ownerApi('/work-groups/'+hardware+'/members',{userId:bot.id,lead})).status,422,'integration cannot become group member or lead ('+lead+')')
 equal(JSON.stringify(await membersOf()),membersBefore,'refused integration membership leaves every group roster unchanged')

 ;(await sql(`INSERT INTO workspaces VALUES('mcp-tools-foreign','Foreign queue fixture','2026-01-01');
 INSERT INTO work_groups(id,workspace_id,name,created_by,created_at) VALUES('mcp-tools-foreign-group','mcp-tools-foreign','Foreign Hardware',${quoted(session.principal.userId)},'2026-01-01')`))
 for(const groupIds of [undefined,[],['mcp-tools-unknown'],['mcp-tools-foreign-group']])
  equal((await ownerApi('/mcp-credentials',{...grant,groupIds})).status,400,'mint refuses missing, unknown or foreign queue grants')

 const route=async(workId,groupId)=>{
  const current=await value(ownerApi('/work/'+workId))
  return value(ownerApi('/work/'+workId+'/group',{groupId,revision:current.work.revision,assigneeId:null}))
 }
 const file=async(key,title,groupId,sensitivity='normal',api=employeeSession.api)=>{
  const work=await value(api('/work',{title,body:'The external monitor is flickering during ordinary work.',kind:'incident',sensitivity,deduplicationKey:'API-003-'+key,
   ...(api===ownerApi?{beneficiaryId:employee.id}:{}),context:{email:'mcp-context-private@example.test',phone:'202-555-0199',manager:'MCP-HIDDEN-MANAGER',hrFact:'MCP-HIDDEN-HR'}}),201)
  await route(work.id,groupId);return work
 }
 const [normal,other,restricted,hr]=await Promise.all([
  file('hardware','Monitor flickers at the desk',hardware),
  file('network','Network queue confidential marker',network.id),
  file('restricted','Restricted investigation marker',hardware,'restricted'),
  file('hr','HR accommodation marker',hardware,'hr',ownerApi),
 ])
 const placed=await value(ownerApi('/work/'+normal.id))
 equal((await ownerApi('/work/'+normal.id+'/group',{groupId:hardware,revision:(await value(ownerApi('/work/'+normal.id))).work.revision,assigneeId:bot.id})).status,422,'queue grant never permits assigning the bot')
 equal((await ownerApi('/work/'+normal.id+'/commands',{command:'assign',assigneeId:bot.id,revision:(await value(ownerApi('/work/'+normal.id))).work.revision,reason:'Try assigning integration'})).status,422,'native assign refuses integration principal')
 const unassigned=await value(ownerApi('/work/'+normal.id))
 equal([unassigned.work.assignee_id,unassigned.work.revision],[placed.work.assignee_id,placed.work.revision],'refusing the bot as assignee leaves the ticket owner and revision unchanged')

 // Mint against populated native authority records, including a decision still open.
 const person=await value(ownerApi('/people',{source:'synthetic-linen-13000',sourceId:employee.id,name:'synthetic-linen-13001',managerId:issuer.id,observedAt:new Date().toISOString(),effectiveAt:new Date().toISOString()}),201)
 await value(ownerApi('/people/'+person.id+'/binding',{expectedRevision:person.revision,memberId:employee.id,managerId:issuer.id}))
 const calendar=await value(ownerApi('/calendars',{name:'synthetic-linen-13002',timezone:'America/New_York',weekdays:[1,2,3,4,5],startHour:9,endHour:17,holidays:[],holidayCatalog:'us-federal'}),201)
 const approvalItem=await value(ownerApi('/catalog',{name:'synthetic-linen-13003',kind:'device',target:'synthetic-linen-13004',ownerId:issuer.id,requiresManager:true}),201)
 const approvalConfig=await value(ownerApi('/catalog/'+approvalItem.id+'/approvals',{revision:1,calendarId:calendar.id,approvals:['first','second'].map(key=>({key,name:'synthetic-linen-13005 '+key,mode:'any',approvers:[{type:'member',userId:issuer.id}]}))}))
 const approvalWork=await file('mint-approval','synthetic-linen-13006',hardware)
 await value(employeeSession.api('/work/'+approvalWork.id+'/fulfilment',{catalogId:approvalItem.id,catalogRevision:approvalConfig.revision,beneficiaryId:employee.id,purpose:'synthetic-linen-13007'}),201)
 const managerPacket=(await value(issuerSession.api('/fulfilment-decisions'))).items.find(item=>item.workId===approvalWork.id)
 check(managerPacket,'real independent manager receives an approval before MCP mint')
 const managerInput={...managerPacket,expectedHolderId:managerPacket.holderId,idempotencyKey:'synthetic-linen-13008'}
 await value(issuerSession.api('/work/'+approvalWork.id+'/fulfilment/approve',managerInput))
 const stagePacket=async()=>{
  const packet=(await value(issuerSession.api('/approval-stages'))).items.find(item=>item.workId===approvalWork.id)
  check(packet,'real configured approver receives an open stage');return packet
 }
 const firstStage=await stagePacket()
 await value(issuerSession.api('/work/'+approvalWork.id+'/approval-stage',{...firstStage,decision:'approved',idempotencyKey:'synthetic-linen-13009'}))
 const pendingStage=await stagePacket()
 equal(pendingStage.stageKey,'second','second stage remains actionable while first decision is retained')
 const pendingInput={...pendingStage,decision:'approved',idempotencyKey:'synthetic-linen-13010'}
 const pendingManagerWork=await value(employeeSession.api('/work',{title:'synthetic-linen-13014',body:'synthetic-linen-13015',kind:'request',deduplicationKey:'synthetic-linen-13016'}),201)
 await value(employeeSession.api('/work/'+pendingManagerWork.id+'/fulfilment',{catalogId:approvalItem.id,catalogRevision:approvalConfig.revision,beneficiaryId:employee.id,purpose:'synthetic-linen-13017'}),201)
 const pendingManager=(await value(issuerSession.api('/fulfilment-decisions'))).items.find(item=>item.workId===pendingManagerWork.id)
 check(pendingManager,'independent manager also has a genuinely pending approval at mint time')
 const pendingManagerInput={...pendingManager,expectedHolderId:pendingManager.holderId,idempotencyKey:'synthetic-linen-13018'}
 const connection=await value(ownerApi('/connections',{provider:'okta',name:'synthetic-linen-13011',config:{orgUrl:'https://synthetic-linen-1.okta.com'}}),201)
 const executionInput={principalId:bot.id,beneficiaryId:employee.id,action:'group.add',actionVersion:1,target:'synthetic-linen-13012',connectionId:connection.id,
  validFrom:new Date(Date.now()-60000).toISOString(),validUntil:new Date(Date.now()+3600000).toISOString(),maxUses:1,conditions:{}}
 const executionGrant=await value(ownerApi('/grants',executionInput),201)
 const authorityTables=['memberships','work_group_members','work_department_roles','work_department_role_members','execution_automation_principals',
  'work_fulfilments','work_fulfilment_approvals','work_approval_stages','work_approval_decisions','work_approval_tokens','execution_grants','execution_grant_revocations']
 const authorityState=async()=>Object.fromEntries(await Promise.all(authorityTables.map(async table=>[table,
  await sql(`SELECT * FROM ${table} WHERE workspace_id=${quoted(session.principal.workspaceId)} ORDER BY rowid`)])))
 const beforeMint=await authorityState()
 equal(JSON.parse(beforeMint.memberships.find(row=>row.user_id===bot.id).roles_json),['integration'],'mint target genuinely holds only the integration role')
 check(beforeMint.execution_automation_principals.some(row=>row.user_id===bot.id&&row.revoked_at===null),'mint target is an active persisted automation principal')
 check(beforeMint.work_fulfilment_approvals.some(row=>row.work_id===approvalWork.id),'manager approval snapshot is nonempty')
 check(beforeMint.work_approval_decisions.some(row=>row.work_id===approvalWork.id&&row.decision==='approved'),'stage decision snapshot is nonempty')
 check(beforeMint.execution_grants.some(row=>row.id===executionGrant.id&&row.principal_id===bot.id),'service execution grant already belongs to the mint target')
 const approvalCredential=await mint({name:'synthetic-linen-13013',scopes:['work.read','work.create','work.comment'],tools:['work.list','work.get','work.search','work.history','work.create','work.comment']})
 equal(await authorityState(),beforeMint,'owner mint preserves all memberships, roles, approvals and service execution grants byte for byte')
 equal((await tool(approvalCredential.secret,'work.get',{workId:approvalWork.id})).id,approvalWork.id,'minted credential really reads its granted ticket')
 for(const [name,args] of [['approve',pendingManagerInput],['decide',pendingInput],['work.fulfilment.approve',pendingManagerInput],['work.approval-stage',pendingInput]]) {
  const protocol=await rpc(approvalCredential.secret,name,args)
  equal(protocol.value.error?.code,-32601,'approval and decision are not MCP methods')
  const offered=await call(approvalCredential.secret,name,args)
  equal(offered.status,400,'unregistered approval tool is refused')
  equal(offered.value.error?.data?.code,'tool_not_found','approval and decision are not callable tools')
 }
 for(const [path,input] of [['/work/'+pendingManagerWork.id+'/fulfilment/approve',pendingManagerInput],['/work/'+approvalWork.id+'/approval-stage',pendingInput],['/grants',executionInput]]) {
  for(const nativeCookie of [false,true]) {
   const options={method:'POST',body:input,headers:{Authorization:'Bearer '+approvalCredential.secret}}
   const denied=await (nativeCookie?issuerSession.raw(path,options):request('/api/v1'+path,options))
   equal(denied.status,401,'MCP bearer alone or with a native approver session is refused')
   equal((await denied.json()).error.code,'rest_auth_required','native decision refuses the MCP audience before execution')
  }
 }
 equal(await authorityState(),beforeMint,'refused MCP approvals and decisions change no authority or existing record')
 const preserved=await value(employeeSession.api('/work/'+approvalWork.id+'/approvals/'+approvalItem.id))
 equal(preserved.manager.state,'approved','mint retains existing manager approval')
 equal(preserved.stages.map(stage=>stage.state),['approved','pending'],'mint and refusals retain the recorded approval and open decision')
 check((await value(issuerSession.api('/fulfilment-decisions'))).items.some(item=>item.workId===pendingManagerWork.id),'MCP attempts leave the pending manager approval actionable by its holder')
 await value(issuerSession.api('/work/'+pendingManagerWork.id+'/fulfilment/approve',pendingManagerInput))
 equal((await value(employeeSession.api('/work/'+pendingManagerWork.id+'/approvals/'+approvalItem.id))).manager.state,'approved','the same pending manager approval completes through its authorized native door')
 await value(issuerSession.api('/work/'+approvalWork.id+'/approval-stage',pendingInput))
 check((await value(employeeSession.api('/work/'+approvalWork.id+'/approvals/'+approvalItem.id))).satisfied,'the same decision still completes through its authorized native door')
 console.log('PASS API-003 point 6 native mint preserves populated membership, roles, approvals and service execution grants; MCP approval and decision refusals leave them unchanged')

 const hidden='MCP-HIDDEN-PRIVATE-NOTE',publicBody='A replacement display cable is being checked.',ownBody='MCP-INTERNAL-COMMENT cable test recorded'
 await value(ownerApi('/work/'+normal.id+'/messages',{body:hidden,visibility:'private',sourceMessageId:'API-003-hidden'}),201)
 await value(ownerApi('/work/'+normal.id+'/messages',{body:publicBody,visibility:'public',sourceMessageId:'API-003-public'}),201)
 for(const visibility of ['public','private']) {
  const upload=await issuerSession.raw('/work/'+normal.id+'/attachments',{method:'POST',body:'MCP-HIDDEN-ATTACHMENT-CONTENT',headers:{'Content-Type':'text/plain','X-Filename':'MCP-HIDDEN-'+visibility+'-attachment.txt','X-Visibility':visibility}})
  equal(upload.status,201,'real '+visibility+' attachment fixture')
 }
 // CATALOG-001: a submitted catalog request and its vendor quote are not ticket-tool payloads.
 const quoteItem=await value(ownerApi('/catalog',{name:'MCP quote item',kind:'service',target:'mcp-quote-item',ownerId:session.principal.userId,form:{quoteRequired:true}}),201)
 const quoteUpload=await employeeSession.raw('/work/'+normal.id+'/catalog-quote',{method:'POST',body:'%PDF-1.7 MCP-HIDDEN-QUOTE-BODY',headers:{'content-type':'application/pdf','X-Filename':'MCP-HIDDEN-QUOTE-NAME.pdf','X-Catalog-Id':quoteItem.id}})
 equal(quoteUpload.status,201,'real catalog quote fixture')
 await value(employeeSession.api('/work/'+normal.id+'/fulfilment',{catalogId:quoteItem.id,catalogRevision:1,beneficiaryId:employee.id,purpose:'MCP-HIDDEN-SUBMISSION-PURPOSE'}),201)
 const field=async(name,type,options=[])=>value(ownerApi('/desk-fields',{name,type,options,kinds:['incident']}),201)
 const [safeField,textField,personalField]=await Promise.all([
  field('Display connector','dropdown',['USB-C','DisplayPort']),field('priority','text'),field('Contact preference','dropdown',['mcp-private-contact@example.test']),
 ])
 for(const [fieldId,fieldValue] of [[safeField.id,'USB-C'],[textField.id,'P1'],[personalField.id,'mcp-private-contact@example.test']])
  await value(ownerApi('/work/'+normal.id+'/fields',{fieldId,value:fieldValue}))
 let projected=await tool(credential.secret,'work.get',{workId:normal.id})
 check(!projected.custom_fields.some(f=>f.id===safeField.id),'dropdown defaults to personal until owner classification')
 equal((await employeeSession.api('/mcp-fields/'+safeField.id+'/classification',{nonpersonal:true})).status,403,'employee cannot classify nonpersonal fields')
 equal((await ownerApi('/mcp-fields/'+textField.id+'/classification',{nonpersonal:true})).status,422,'free text cannot be classified nonpersonal')
 await value(ownerApi('/mcp-fields/'+safeField.id+'/classification',{nonpersonal:true}))
 await value(ownerApi('/work/'+normal.id+'/fields',{fieldId:safeField.id,value:'DisplayPort'}))
 const classification=await value(ownerApi('/work/'+normal.id+'/classification'))
 await value(ownerApi('/work/'+normal.id+'/classification/override',{revision:classification.revision,workRevision:classification.workRevision,type:'incident',category:'hardware',subcategory:'other',impact:'low',urgency:'medium',priority:'P4',reason:'MCP-HIDDEN-CLASSIFICATION-REASON'}))

 equal(await discover(credential.secret),ticketTools,'discovery publishes four tools while calls enforce selected subverbs')
 const readonly=await mint({name:'Read only queue',scopes:['work.read'],tools:['work.list','work.get']})
 equal(await discover(readonly.secret),ticketTools,'readonly discovery describes the registry without widening its scopes or subverbs')
 await scopeRefused(readonly.secret,'work.comment',{workId:normal.id,revision:1,body:'MCP-REFUSED-READONLY',deduplicationKey:'API-003-readonly'})
 await refused(readonly.secret,'work.search',{query:'monitor'},'tool_unavailable')
 await scopeRefused(credential.secret,'work.create',{title:'MCP-REFUSED-CREATE',body:'MCP-REFUSED-CREATE-BODY',deduplicationKey:'API-003-no-create'})
 const allTools=['work.list','work.get','work.search','work.history','work.create','work.comment']
 const full=await mint({name:'Bounded complete ticket tools',scopes:['work.read','work.create','work.comment'],tools:allTools})
 equal(await discover(full.secret),ticketTools,'complete native grant uses the same four-tool registry')
 const listResult=await toolResult(credential.secret,'work.list')
 const listed=listResult.structuredContent
 equal(listed.items.map(w=>w.id).sort(),[normal.id,approvalWork.id].sort(),'Hardware queue lists another employee normal work only')
 equal(resourceLinks(listResult),listed.items.map(w=>ticketUri(w.id)),'list links only to tickets on the returned page')
 const getResult=await toolResult(credential.secret,'work.get',{workId:normal.id})
 projected=getResult.structuredContent
 equal(resourceLinks(getResult),[ticketUri(normal.id)],'ticket get returns the resource link')
 equal(await resource(credential.secret,ticketUri(normal.id)),projected,'resource applies the same scoped projection as ticket get')
 equal(projected.requester,{id:employee.id,name:'Hardware employee'},'requester exposes display identity only')
 equal(projected.beneficiary,{id:employee.id,name:'Hardware employee'},'beneficiary exposes display identity only')
 equal(projected.group.id,hardware,'current group is visible')
 check(projected.messages.some(m=>m.body===publicBody),'public operator reply is readable')
 equal(projected.custom_fields.map(f=>({id:f.id,type:f.type,value:f.value})),[{id:safeField.id,type:'dropdown',value:'DisplayPort'}],'only owner-classified typed nonpersonal field is readable')
 const historyResult=await toolResult(full.secret,'work.history',{workId:normal.id})
 const history=historyResult.structuredContent
 equal(resourceLinks(historyResult),[ticketUri(normal.id)],'history links to the ticket')
 check(history.items.some(e=>e.changes.some(c=>c.field==='custom_field'&&c.field_id===safeField.id&&c.before==='USB-C'&&c.after==='DisplayPort')),'history retains typed nonpersonal before/after')
 check(history.items.some(e=>e.changes.some(c=>c.field==='priority'&&c.after==='P4')),'history retains bounded native classification changes')
 check(!history.items.some(e=>e.changes.some(c=>c.after==='P1'||c.field_id===textField.id||c.field_id===personalField.id)),'personal field named priority cannot impersonate core history')
 const hiddenValues=[hidden,'MCP-HIDDEN-ATTACHMENT','MCP-HIDDEN-QUOTE','MCP-HIDDEN-SUBMISSION-PURPOSE','mcp-context-private@example.test','mcp-private-contact@example.test','MCP-HIDDEN-MANAGER','MCP-HIDDEN-HR','MCP-HIDDEN-CLASSIFICATION-REASON']
 for(const payload of [listed,projected,history])for(const secret of hiddenValues)
  check(!JSON.stringify(payload).includes(secret),'reads and history exclude private notes, attachment metadata, personal and HR facts')
 check(!Object.hasOwn(projected,'attachments')&&!Object.hasOwn(projected,'context_json')&&!Object.hasOwn(projected,'quotes')&&!Object.hasOwn(projected,'catalogSnapshot'),'attachment counts, quotes, catalog submissions and native context are excluded')
 for(const query of [...hiddenValues,'mcp-queue-employee@example.test','Network queue confidential marker','Restricted investigation marker','HR accommodation marker'])
  equal((await tool(full.secret,'work.search',{query})).items,[],'search never matches excluded content')
 const searchResult=await toolResult(full.secret,'work.search',{query:'Monitor flickers'})
 check(searchResult.structuredContent.items.some(w=>w.id===normal.id),'search matches permitted normal ticket text')
 equal(resourceLinks(searchResult),searchResult.structuredContent.items.map(w=>ticketUri(w.id)),'search links only to matching tickets on the returned page')
 const missing=await refused(credential.secret,'work.get',{workId:'mcp-tools-absent'},'not_found')
 const missingResource=await rpc(credential.secret,'resources/read',{uri:ticketUri('mcp-tools-absent')})
 equal(missingResource.status,200,'resource not found uses a protocol response')
 equal(missingResource.value.error,{code:-32602,message:'Resource unavailable',data:{code:'resource_unavailable'}},'missing ticket returns the resource not found error')
 for(const uri of [ticketUri(other.id),ticketUri(restricted.id),ticketUri(hr.id),ticketUri(normal.id,'mcp-tools-foreign')]) {
  const denied=await rpc(credential.secret,'resources/read',{uri})
  equal(denied.status,missingResource.status,'inaccessible ticket has the same status as a missing ticket')
  equal(denied.value.error,missingResource.value.error,'inaccessible and missing ticket resources have the same error')
  equal(denied.value.result,undefined,'inaccessible resource returns no content')
 }
 const listOnly=await mint({name:'List-only queue',scopes:['work.read'],tools:['work.list']})
 const [listLink]=resourceLinks(await toolResult(listOnly.secret,'work.list'))
 check(listLink,'a list-only credential receives ticket references')
 equal((await rpc(listOnly.secret,'resources/read',{uri:listLink})).value.error,missingResource.value.error,'a resource link does not widen the selected verb')
 for(const work of [other,restricted,hr])for(const name of ['work.get','work.history','work.comment']) {
  const denied=await refused(name==='work.get'?credential.secret:full.secret,name,{workId:work.id,...(name==='work.comment'?{revision:1,body:'MCP-REFUSED-HIDDEN',deduplicationKey:'API-003-hidden-'+work.id}:{})},'not_found')
  equal(denied,missing,'absent, HR, restricted and other queue share the same not_found response')
 }
 await value(ownerApi('/mcp-fields/'+safeField.id+'/classification',{nonpersonal:false}))
 check(!(await tool(full.secret,'work.get',{workId:normal.id})).custom_fields.some(f=>f.id===safeField.id),'reclassification removes field on next read')
 check(!(await tool(full.secret,'work.history',{workId:normal.id})).items.some(e=>e.changes.some(c=>c.field_id===safeField.id)),'reclassification removes historical field values immediately')

 // API-007 point 1: a read of a freshly classified, routed ticket with a service and bound SLA equals the independently read native records.
 const readable=await value(ownerApi('/services',{name:'synthetic-linen-14001',description:'synthetic-linen-14002',businessImpact:'synthetic-linen-14003',source:'synthetic-linen-14004',observedAt:new Date().toISOString(),visibility:'workspace'}),201)
 const slaPolicy=await value(ownerApi('/sla-policies',{name:'synthetic-linen-14005',position:700,priority:'P3',category:'hardware',firstResponseMinutes:60,nextResponseMinutes:120,resolutionMinutes:240}),201)
 const core=await value(employeeSession.api('/work',{title:'synthetic-linen-14006',body:'The docking station drops the display link.',kind:'incident',deduplicationKey:'API-007-core',
  context:{serviceId:readable.id,email:'mcp-context-private@example.test',phone:'202-555-0199',manager:'MCP-HIDDEN-MANAGER',hrFact:'MCP-HIDDEN-HR'}}),201)
 await route(core.id,hardware)
 const coreClassification=await value(ownerApi('/work/'+core.id+'/classification'))
 await value(ownerApi('/work/'+core.id+'/classification/override',{revision:coreClassification.revision,workRevision:coreClassification.workRevision,type:'incident',category:'hardware',subcategory:'other',impact:'medium',urgency:'high',priority:'P3',reason:'MCP-HIDDEN-CLASSIFICATION-REASON'}))
 const nativeWork=(await value(ownerApi('/work/'+core.id))).work,nativeClass=(await value(ownerApi('/work/'+core.id+'/classification'))).current
 const nativeSla=await value(ownerApi('/work/'+core.id+'/sla')),nativeGroup=(await value(ownerApi('/work-groups'))).items.find(g=>g.id===nativeWork.group_id)
 check(nativeWork.group_id===hardware&&nativeWork.kind==='incident'&&nativeWork.state==='open','native record holds the routed incident the MCP read must match')
 equal(nativeSla.policy.id,slaPolicy.id,'native SLA is bound to the policy created through the native door')
 const coreView=await tool(full.secret,'work.get',{workId:core.id})
 const target=t=>({target:t.target,startedAt:t.startedAt,dueAt:t.dueAt,metAt:t.metAt,state:t.state,breachedAt:t.breachedAt})
 equal({id:coreView.id,title:coreView.title,kind:coreView.kind,state:coreView.state,revision:coreView.revision,
  created_at:coreView.created_at,updated_at:coreView.updated_at,closed_at:coreView.closed_at,paused_at:coreView.paused_at,response_at:coreView.response_at,resolution_at:coreView.resolution_at},
  {id:nativeWork.id,title:nativeWork.title,kind:nativeWork.kind,state:nativeWork.state,revision:nativeWork.revision,
   created_at:nativeWork.created_at,updated_at:nativeWork.updated_at,closed_at:nativeWork.closed_at??null,paused_at:nativeWork.paused_at??null,response_at:nativeWork.response_at??null,resolution_at:nativeWork.resolution_at??null},
  'MCP read matches the native record for title, kind, state, revision and timestamps')
 equal({priority:coreView.priority,impact:coreView.impact,urgency:coreView.urgency,category:coreView.category,subcategory:coreView.subcategory},
  {priority:nativeClass.priority,impact:nativeClass.impact,urgency:nativeClass.urgency,category:{id:nativeClass.category,label:nativeClass.category},subcategory:nativeClass.subcategory},
  'MCP read matches the native classification')
 equal({priority:coreView.priority,impact:coreView.impact,urgency:coreView.urgency,category:coreView.category.id},{priority:'P3',impact:'medium',urgency:'high',category:'hardware'},'the classification is the one the owner entered, not a default')
 equal(coreView.service,{id:readable.id,label:'synthetic-linen-14001'},'service id and label are the registered readable service')
 equal(coreView.group,{id:nativeGroup.id,label:nativeGroup.name},'group id and label match the native queue')
 equal(coreView.sla.policy,{id:nativeSla.policy.id,revision:nativeSla.policy.revision,hours:nativeSla.policy.hours,firstResponseMinutes:60,nextResponseMinutes:120,resolutionMinutes:240,
  pauseOn:nativeSla.policy.pauseOn,boundAt:nativeSla.policy.boundAt},'SLA policy snapshot matches the native clock without its name or calendar')
 equal([coreView.sla.firstResponse,coreView.sla.resolution],[target(nativeSla.firstResponse),target(nativeSla.resolution)],'SLA targets match the native clock')
 equal([coreView.sla.firstResponse.dueAt,coreView.sla.resolution.dueAt],[new Date(Date.parse(nativeWork.created_at)+3600000).toISOString(),new Date(Date.parse(nativeWork.created_at)+14400000).toISOString()],'SLA due times are the ticket opening plus the policy minutes')
 for(const key of ['name','calendar','messages'])check(!Object.hasOwn(coreView.sla.policy,key)&&!Object.hasOwn(coreView.sla,key),'SLA projection omits '+key)
 for(const secret of hiddenValues)check(!JSON.stringify(coreView).includes(secret),'core read keeps private notes, context and classification reason out')

 // A retained HR boundary still excludes MCP when its explicit queue grant matches the new placement.
 const hrDepartment=await value(ownerApi('/departments',{name:'synthetic-linen-12100',kind:'hr'}),201)
 const itDepartment=await value(ownerApi('/departments',{name:'synthetic-linen-12101',kind:'it'}),201)
 const hrQueue=await value(ownerApi('/work-groups',{name:'synthetic-linen-12102',departmentId:hrDepartment.id}),201)
 const itQueue=await value(ownerApi('/work-groups',{name:'synthetic-linen-12103',departmentId:itDepartment.id}),201)
 const retainedTitle='synthetic-linen-12104',retainedNote='synthetic-linen-12105'
 const retained=await value(employeeSession.api('/work',{departmentId:hrDepartment.id,title:retainedTitle,body:'synthetic-linen-12106',deduplicationKey:'synthetic-linen-12107'}),201)
 await route(retained.id,hrQueue.id)
 await value(ownerApi('/work/'+retained.id+'/messages',{body:retainedNote,visibility:'private',sourceMessageId:'synthetic-linen-12108'}),201)
 const retainedCredential=await mint({name:'synthetic-linen-12109',groupIds:[hrQueue.id,itQueue.id,hardware],scopes:['work.read'],tools:['work.get','work.list','work.search']})
 const excludesRetained=async()=>{
  equal(await refused(retainedCredential.secret,'work.get',{workId:retained.id},'not_found'),missing,'HR-protected work has the same response as absent work')
  const queued=await tool(retainedCredential.secret,'work.list')
  check(!queued.items.some(item=>item.id===retained.id),'matching queue grants never list HR-protected work')
  for(const query of [retainedTitle,retainedNote]) {
   const found=await tool(retainedCredential.secret,'work.search',{query})
   equal({items:found.items,total:found.total},{items:[],total:0},'protected source text and private history reveal neither results nor counts')
   check(!JSON.stringify(queued).includes(query),'queue payload contains no protected source text')
  }
 }
 await excludesRetained()
 for(const destination of [{departmentId:itDepartment.id,groupId:itQueue.id},{departmentId:null,groupId:hardware}]) {
  const current=await value(ownerApi('/work/'+retained.id))
  const moved=await value(ownerApi('/work/'+retained.id+'/department',{revision:current.work.revision,...destination,reason:'synthetic-linen-12110'}))
  equal({id:moved.work.id,departmentId:moved.work.department_id,groupId:moved.work.group_id,sensitivity:moved.work.sensitivity},
   {id:retained.id,departmentId:destination.departmentId,groupId:destination.groupId,sensitivity:'normal'},'owner handoff really places the same normal ticket in an explicitly granted destination queue')
  equal(JSON.parse(moved.work.protected_departments_json),[hrDepartment.id],'IT and legacy placement both retain the original HR boundary')
  await excludesRetained()
 }
 const retainedGrantView=await tool(retainedCredential.secret,'work.get',{workId:normal.id})
 check(!Object.hasOwn(retainedGrantView,'quotes')&&!Object.hasOwn(retainedGrantView,'catalogSnapshot'),'department queue grants do not add quote or submission payload authority')
 check(!JSON.stringify(retainedGrantView).includes('MCP-HIDDEN-QUOTE'),'matching ordinary queue access still excludes quote content and metadata')

 // No work-intake, mail/notification or provider/model attempt is part of a comment.
 const effectTables=['work_intake_events','execution_outbox','execution_operations','execution_provider_attempts','intelligence_attempts']
 const effects=async()=>Object.fromEntries((await sql(effectTables.map(table=>`SELECT '${table}' table_name,count(*) n FROM ${table} WHERE workspace_id=${quoted(session.principal.workspaceId)}`).join(' UNION ALL '))).map(row=>[row.table_name,row.n]))
 const beforeEffects=(await effects()),beforeComment=await tool(credential.secret,'work.get',{workId:normal.id})
 const replyResult=await toolResult(credential.secret,'work.comment',{workId:normal.id,revision:beforeComment.revision,body:ownBody,deduplicationKey:'API-003-own-comment'})
 const commented=replyResult.structuredContent
 equal(commented.revision,beforeComment.revision+1,'comment advances the revision read')
 equal(resourceLinks(replyResult),[ticketUri(normal.id)],'reply links to the updated ticket')
 const afterReply=await resource(credential.secret,resourceLinks(replyResult)[0])
 equal(afterReply.revision,commented.revision,'reply resource has the committed revision')
 check(afterReply.messages.some(message=>message.body===ownBody),'reply resource includes the committed internal comment for its author')
 equal((await effects()),beforeEffects,'internal comment creates no notification, provider or intake work')
 await refused(credential.secret,'work.comment',{workId:normal.id,revision:beforeComment.revision,body:'MCP-STALE-COMMENT',deduplicationKey:'API-003-stale'},'revision_conflict')
 const ownerView=await value(ownerApi('/work/'+normal.id))
 const ownMessage=ownerView.messages.find(m=>m.body===ownBody)
 check(ownMessage,'native conversation contains committed MCP comment')
 const nativeActivity=await value(ownerApi('/work/'+normal.id+'/activity'))
 check(nativeActivity.items.some(e=>e.body===ownBody&&e.actorKind==='agent'&&e.actor==='Desk bot for Owner'),'native activity labels the preparing agent and its real sponsor independently of comment text')
 equal({author:ownMessage.author_id,visibility:ownMessage.visibility},{author:bot.id,visibility:'private'},'comment is internal and attributed to integration principal')
 check(!(await value(employeeSession.api('/work/'+normal.id))).messages.some(m=>m.body===ownBody),'employee receives no requester reply from MCP internal comment')
 check((await tool(full.secret,'work.get',{workId:normal.id})).messages.some(m=>m.body===ownBody),'principal reads its own internal comment')
 check((await tool(full.secret,'work.history',{workId:normal.id})).items.some(e=>e.body===ownBody&&e.actor===bot.id&&e.actorKind==='automation'),'filtered history retains own comment with principal identity')
 equal((await tool(full.secret,'work.search',{query:ownBody})).items.map(w=>w.id),[normal.id],'search includes only the principal own private comment')

 const createResult=await toolResult(full.secret,'work.create',{title:'Desk bot diagnostic cable request',body:'Please obtain a spare display cable.',kind:'request',deduplicationKey:'API-003-own-create'})
 const own=createResult.structuredContent
 equal({requester:own.requester.id,beneficiary:own.beneficiary.id,group:own.group},{requester:bot.id,beneficiary:bot.id,group:null},'create files normal own work without chosen queue placement')
 equal(resourceLinks(createResult),[ticketUri(own.id)],'create returns the new ticket resource link')
 const createdResource=await resource(full.secret,resourceLinks(createResult)[0])
 equal(createdResource,own,'following the create link reads back the new ticket')
 check(createdResource.messages.some(message=>message.body==='Please obtain a spare display cable.'),'the untrusted resource contains the text filed on create')
 equal((await tool(full.secret,'work.get',{workId:own.id})).id,own.id,'own-created normal ticket is get-readable')
 check((await tool(full.secret,'work.search',{query:'Desk bot diagnostic cable request'})).items.some(w=>w.id===own.id),'own-created normal ticket is search-readable')
 check(!(await tool(full.secret,'work.list')).items.some(w=>w.id===own.id),'own-created unplaced ticket is absent from queue list')
 await refused(full.secret,'work.history',{workId:own.id},'not_found')
 await refused(full.secret,'work.comment',{workId:own.id,revision:own.revision,body:'MCP-REFUSED-OWN-UNPLACED',deduplicationKey:'API-003-own-unplaced'},'not_found')

 equal((await tool(full.secret,'work.create',{title:'Desk bot diagnostic cable request',body:'Please obtain a spare display cable.',kind:'request',deduplicationKey:'API-003-own-create'})).id,own.id,'stable create replay returns the original ticket')
 await refused(full.secret,'work.create',{title:'Desk bot changed material request',body:'Please obtain a spare display cable.',kind:'request',deduplicationKey:'API-003-own-create'},'idempotency_conflict')
 const refusalKey=crypto.randomUUID();
 const dangerous=[{groupId:hardware},{beneficiaryId:employee.id},{requesterId:employee.id},{sensitivity:'hr'},{assigneeId:bot.id},{state:'closed'},{priority:'P1'},{context:{grant:'owner'}},{kind:'lifecycle'}]
 for(const patch of dangerous)await refused(full.secret,'work.create',{title:'MCP-REFUSED-DANGEROUS',body:'MCP-REFUSED-DANGEROUS-BODY',deduplicationKey:refusalKey,...patch},'invalid_arguments')
 check(!(await value(ownerApi('/work'))).items.some(w=>w.title==='MCP-REFUSED-DANGEROUS'),'invalid create arguments commit no ticket')
 await route(own.id,hardware)
 check((await tool(full.secret,'work.list')).items.some(w=>w.id===own.id),'own work joins list only after native owner grants current queue placement')

 await route(normal.id,network.id)
 check(!(await tool(credential.secret,'work.list')).items.some(w=>w.id===normal.id),'moving out removes ticket on the next list')
 await refused(credential.secret,'work.get',{workId:normal.id},'not_found')
 equal((await rpc(credential.secret,'resources/read',{uri:ticketUri(normal.id)})).value.error,missingResource.value.error,'an existing link follows live queue access after a move')
 await route(normal.id,hardware)
 const beforeRace=await value(ownerApi('/work/'+normal.id))
 ;(await sql(`CREATE TRIGGER test_mcp_comment_move AFTER INSERT ON work_messages
 WHEN NEW.work_id=${quoted(normal.id)} AND NEW.source_key LIKE 'mcp:%'
 BEGIN UPDATE work_records SET group_id=${quoted(network.id)},revision=revision+1 WHERE id=NEW.work_id; END`))
 try {
  await refused(credential.secret,'work.comment',{workId:normal.id,revision:beforeRace.work.revision,body:'MCP-ROLLBACK-COMMENT',deduplicationKey:'API-003-race'},'mcp_commit_conflict')
 } finally {(await sql('DROP TRIGGER test_mcp_comment_move'))}
 const afterRace=await value(ownerApi('/work/'+normal.id))
 equal({group:afterRace.work.group_id,revision:afterRace.work.revision,messages:afterRace.messages.map(m=>m.id).sort()},
  {group:beforeRace.work.group_id,revision:beforeRace.work.revision,messages:beforeRace.messages.map(m=>m.id).sort()},'mid-comment movement rolls back message, revision and fixture movement atomically')

 // Recheck each live authority component after the internal message insert,
 // within the same transaction; refusal must roll the attempted comment back.
 const authorityRaces=[
  `UPDATE mcp_credentials SET queue_groups_json='[]',grant_version=grant_version+1,grant_updated_by=${quoted(session.principal.userId)} WHERE id=${quoted(credential.id)}`,
  `UPDATE mcp_credentials SET scopes_json='["work.read"]' WHERE id=${quoted(credential.id)}`,
  `UPDATE mcp_credentials SET tools_json='["work.get"]' WHERE id=${quoted(credential.id)}`,
  `UPDATE mcp_credentials SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=${quoted(credential.id)}`,
  `UPDATE mcp_credentials SET state='revoked',secret_hash=NULL WHERE id=${quoted(credential.id)}`,
  `UPDATE memberships SET active=0 WHERE workspace_id=${quoted(session.principal.workspaceId)} AND user_id=${quoted(bot.id)}`,
  `UPDATE memberships SET roles_json='["integration","owner"]' WHERE workspace_id=${quoted(session.principal.workspaceId)} AND user_id=${quoted(bot.id)}`,
  `UPDATE execution_automation_principals SET revoked_at='2026-01-01' WHERE workspace_id=${quoted(session.principal.workspaceId)} AND user_id=${quoted(bot.id)}`,
  `UPDATE memberships SET roles_json='["employee"]' WHERE workspace_id=${quoted(session.principal.workspaceId)} AND user_id=${quoted(session.principal.userId)}`,
 ]
 for(const [i,mutation] of authorityRaces.entries()) {
  ;(await sql(`CREATE TRIGGER test_mcp_comment_authority AFTER INSERT ON work_messages WHEN NEW.work_id=${quoted(normal.id)} AND NEW.source_key LIKE 'mcp:%' BEGIN ${mutation}; END`))
  try {await refused(credential.secret,'work.comment',{workId:normal.id,revision:beforeRace.work.revision,body:'MCP-AUTHORITY-ROLLBACK-'+i,deduplicationKey:'API-003-authority-race-'+i},'mcp_commit_conflict')}
  finally {(await sql('DROP TRIGGER test_mcp_comment_authority'))}
  const current=await value(ownerApi('/work/'+normal.id))
  equal(current.messages.map(m=>m.id).sort(),beforeRace.messages.map(m=>m.id).sort(),'commit authority loss rolls back the internal comment')
  equal((await rpc(credential.secret)).status,200,'transaction rollback preserves the original live authority')
 }
 ;(await sql(`CREATE TRIGGER test_mcp_comment_audit BEFORE INSERT ON audit_events WHEN NEW.action='mcp.call' BEGIN SELECT RAISE(ABORT,'test_mcp_audit_unavailable'); END`))
 try {equal((await call(credential.secret,'work.comment',{workId:normal.id,revision:beforeRace.work.revision,body:'MCP-AUDIT-ROLLBACK',deduplicationKey:'API-003-audit-failure'})).status,500,'failed call audit rolls back comment')}
 finally {(await sql('DROP TRIGGER test_mcp_comment_audit'))}
 equal((await value(ownerApi('/work/'+normal.id))).messages.map(m=>m.id).sort(),beforeRace.messages.map(m=>m.id).sort(),'failed audit leaves no internal comment')
 equal((await effects()),beforeEffects,'refused comments and creation do not dispatch effects or intake')

 const narrowed=await mint({name:'Narrowing proof'})
 const narrow=await value(ownerApi('/mcp-credentials/'+narrowed.id+'/narrow',{revision:narrowed.grantVersion,groupIds:[]}))
 equal(narrow.grant_version,narrowed.grantVersion+1,'narrowing advances grant version')
 equal(JSON.parse(narrow.queue_groups_json),[],'narrowing removes Hardware immediately')
 equal(await discover(narrowed.secret),ticketTools,'queue narrowing retains discovery while removing native record access')
 await refused(narrowed.secret,'work.get',{workId:normal.id},'not_found')
 equal((await ownerApi('/mcp-credentials/'+narrowed.id+'/narrow',{revision:narrow.grant_version,groupIds:[hardware]})).value.error?.code,'mcp_grant_widening_requires_remint','widening requires a new credential')
 equal((await ownerApi('/mcp-credentials/'+narrowed.id+'/narrow',{revision:narrowed.grantVersion,groupIds:[]})).status,409,'stale grant revision refuses narrowing')
 const reminted=await mint({name:'New queue authority'})
 equal((await tool(reminted.secret,'work.get',{workId:normal.id})).id,normal.id,'new owner mint restores explicitly selected queue access')
 const issued=await mint({name:'Second owner issuer proof'},issuerSession.api)
 equal((await tool(issued.secret,'work.get',{workId:normal.id})).id,normal.id,'second owner issued credential starts usable')
 await value(ownerApi('/members/'+issuer.id,{roles:['employee'],active:true},'PATCH'))
 const lost=await rpc(issued.secret)
 equal(lost.status,401,'issuer owner loss refuses next call')
 equal(lost.value.error,{code:-32001,message:'Unauthorized'},'issuer loss refuses protocol access without resource disclosure')
 const managed=(await value(ownerApi('/mcp-credentials'))).items
 equal(managed.find(c=>c.id===issued.id).state,'revoked','issuer loss durably revokes its credential')
 check(!JSON.stringify(managed).includes(issued.secret),'management never re-exposes secret')
 equal((await rpc(credential.secret)).status,200,'main issuing owner and credential remain active')

 const audits=(await sql("SELECT * FROM audit_events WHERE action LIKE 'mcp.%'"))
 const audit=(action,target)=>audits.filter(a=>a.action===action&&a.target===target)
 equal(JSON.parse(audit('mcp.credential_minted',credential.id)[0].detail_json).groupIds,[hardware],'mint audit records selected queue ids')
 const narrowedAudit=JSON.parse(audit('mcp.queue_grant_narrowed',narrowed.id)[0].detail_json)
 equal({groupIds:narrowedAudit.groupIds,version:narrowedAudit.grantVersion},{groupIds:[],version:narrow.grant_version},'narrow audit records ids and new version')
 const issuerAudit=JSON.parse(audit('mcp.credential_revoked',issued.id)[0].detail_json)
 equal({issuerId:issuerAudit.issuerId,reason:issuerAudit.reason},{issuerId:issuer.id,reason:'mcp_issuer_inactive'},'issuer loss audit identifies responsible owner and refusal')
 const calls=audits.filter(a=>a.action==='mcp.call').map(a=>({...a,detail:JSON.parse(a.detail_json)}))
 check(calls.some(a=>a.detail.tool==='work.comment'&&a.detail.outcome==='success'&&a.detail.targetIds.includes(normal.id)),'successful internal comment audits tool and target id')
 check(calls.some(a=>a.detail.outcome==='mcp_commit_conflict'&&a.detail.targetIds.includes(normal.id)),'commit refusal is audited without body')
 for(const row of calls) {
  equal(row.actor_id,bot.id,'call audit attributes integration principal')
  check(Object.keys(row.detail).every(k=>['credentialId','principalId','method','tool','targetIds','outcome'].includes(k)),'call audit uses closed id-only payload')
 }
 const auditText=JSON.stringify(audits)
 for(const excluded of [credential.secret,full.secret,readonly.secret,issued.secret,hidden,ownBody,'MCP-ROLLBACK-COMMENT','MCP-STALE-COMMENT','MCP-REFUSED-DANGEROUS-BODY','mcp-private-contact@example.test'])
  check(!auditText.includes(excluded),'MCP audit excludes secrets, free text and personal values')
 check((await sql(`SELECT secret_hash FROM mcp_credentials WHERE id=${quoted(issued.id)}`))[0].secret_hash===null,'issuer revocation clears stored hash')

 // DESK-017: erasing an actor preserves authorized facts on somebody else's work.
 const historyActor=await value(ownerApi('/members',{email:'synthetic-linen-12900@example.test',name:'synthetic-linen-12901 Alice',password,roles:['operator']}),201)
 const historyActorSession=await nativeSession('synthetic-linen-12900@example.test',password)
 const historyClassify=async priority=>{
  const c=await value(historyActorSession.api('/work/'+normal.id+'/classification'))
  await value(historyActorSession.api('/work/'+normal.id+'/classification/override',{revision:c.revision,workRevision:c.workRevision,type:'incident',category:'hardware',subcategory:'laptop',impact:'low',urgency:'medium',priority,reason:'synthetic-linen-12902'}))
 }
 await historyClassify('P3');await historyClassify('P2')
 await value(historyActorSession.api('/work/'+normal.id+'/fields',{fieldId:textField.id,value:'synthetic-linen-12903 private history marker'}))
 const actorHistoryBefore=await tool(full.secret,'work.history',{workId:normal.id})
 const actorPriority=actorHistoryBefore.items.find(e=>e.changes.some(c=>c.field==='priority'&&c.before==='P3'&&c.after==='P2'))
 check(actorPriority,'actor original priority change is visible through bounded MCP')
 await value(ownerApi('/people/'+historyActor.id+'/erase',{revision:0,reason:'synthetic-linen-12904'}))
 const actorHistoryAfter=await tool(full.secret,'work.history',{workId:normal.id})
 const retainedActor=actorHistoryAfter.items.find(e=>e.id===actorPriority.id)
 equal(retainedActor.actor,'Erased person','MCP keeps an unlinkable erased actor')
 check(retainedActor.changes.some(c=>c.field==='priority'&&c.before==='P3'&&c.after==='P2'),'MCP preserves approved original priority values')
 check(!JSON.stringify(actorHistoryAfter).includes(historyActor.id)&&!JSON.stringify(actorHistoryAfter).includes('synthetic-linen-12903'),'MCP does not recover erased actor or private text')
 equal((await tool(full.secret,'work.search',{query:'synthetic-linen-12903'})).items,[],'erased history text is absent from MCP search')

 // Team provisioning is outside this slice. Seed the durable Business mapping
 // and a more privileged membership in an older, separate workspace.
 const sponsor={sub:'mcp-business-employee',email:'mcp-queue-employee@example.test'}
 const foreignWorkspace='mcp-tools-foreign',foreignTicket='mcp-business-foreign-ticket'
 await sql(`INSERT INTO bs_settings(singleton) VALUES(1) ON CONFLICT(singleton) DO NOTHING;
  INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role)
    VALUES(${quoted(sponsor.email)},${quoted(employee.id)},0,'active',${quoted(sponsor.sub)},'member');
  INSERT INTO memberships VALUES(${quoted(foreignWorkspace)},${quoted(employee.id)},'["owner"]',1);
  INSERT INTO work_records(id,workspace_id,requester_id,beneficiary_id,kind,title,created_at,updated_at,dedup_key)
    VALUES(${quoted(foreignTicket)},${quoted(foreignWorkspace)},${quoted(employee.id)},${quoted(employee.id)},'request',
      'Separate workspace ticket','2026-01-01','2026-01-01','mcp-business-foreign')`)
 const businessBearer=await policyFixture.token(sponsor)
 const missingBusinessResource=await rpc(businessBearer,'resources/read',{uri:ticketUri('mcp-tools-absent')})
 equal(missingBusinessResource.value.error,missingResource.value.error,'Business sponsor gets the same missing resource error')
 for(const uri of [ticketUri(foreignTicket,foreignWorkspace),ticketUri(foreignTicket)]) {
  const denied=await rpc(businessBearer,'resources/read',{uri})
  equal(denied.status,missingResource.status,'Business sponsor gets the same transport status for a foreign ticket')
  equal(denied.value.error,missingResource.value.error,'Business sponsor cannot follow a link into another workspace')
  equal(denied.value.result,undefined,'the foreign resource returns no content')
  equal((await rpc(credential.secret,'resources/read',{uri})).value.error,missingResource.value.error,'local credential cannot follow a foreign ticket link')
 }
 await refused(businessBearer,'work.get',{workId:foreignTicket},'not_found')
 const sponsorGet=await toolResult(businessBearer,'work.get',{workId:normal.id})
 equal(resourceLinks(sponsorGet),[ticketUri(normal.id)],'Business links use the workspace in which the sponsor was admitted')
 const sponsorTicket=await resource(businessBearer,resourceLinks(sponsorGet)[0])
 equal(sponsorTicket,sponsorGet.structuredContent,'Business resource matches the scoped get')
 check(sponsorTicket.messages.some(message=>message.body===publicBody),'Business employee can read the public reply')
 check(sponsorTicket.messages.every(message=>message.visibility==='public'),'Business employee receives no private messages')
 await sql(`DELETE FROM bs_team WHERE business_id=${quoted(sponsor.sub)};
  DELETE FROM work_records WHERE id=${quoted(foreignTicket)};
  DELETE FROM memberships WHERE workspace_id=${quoted(foreignWorkspace)} AND user_id=${quoted(employee.id)}`)

 await value(ownerApi('/people/'+employee.id+'/erase',{revision:0,reason:'API-003 authorized subject erasure'}))
 await refused(credential.secret,'work.get',{workId:normal.id},'not_found')
 await refused(full.secret,'work.history',{workId:normal.id},'not_found')
 check(!(await tool(credential.secret,'work.list')).items.some(w=>w.id===normal.id),'subject erasure removes the ticket from queue reads')
 equal((await tool(full.secret,'work.search',{query:'Monitor flickers'})).items,[],'subject erasure removes content from MCP search')
 return {normalId:normal.id,employeeId:employee.id,ownId:own.id,hardwareId:hardware,networkId:network.id}
}
