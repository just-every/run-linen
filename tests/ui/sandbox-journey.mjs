import { hoverTooltip, waitForTooltipOpacity } from './transition-helpers.mjs';
import { seedSandboxRouting, editSandboxRouting, assertSandboxRoutingPromoted } from './sandbox-routing-journey.mjs';
import assert from 'node:assert/strict';
import { captureJourney } from './viewport-evidence.mjs';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { action, apiFor, finishFirstRun, signIn } from './connected-helpers.mjs';

export async function sandboxJourney({page,api,base,out,width}) {
 assert.ok([1440,390].includes(width));
 await page.setViewportSize({width,height:width===390?844:1000});
 out+=`/sandbox-${width}`;
 await mkdir(out,{recursive:true});
 const capture=async(page,options)=>{
  assert.equal(page.viewportSize().width,width,'The configuration journey stays at its actual viewport');
  await page.waitForFunction(()=>!document.querySelector('.loading'));
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,options.path);
  await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(()=>document.activeElement?.tagName),'BODY','Keyboard reaches native controls');
  if(process.env.LINEN_CAPTURE)await page.screenshot(options);
 };

 const session=await api('/session'),owner=session.user.id,suffix=crypto.randomUUID().slice(0,6);
 const reviewerEmail=`synthetic-linen-${suffix}@example.test`,password='synthetic-linen-455';
 await api('/members',{name:'Sandbox reviewer',email:reviewerEmail,password,roles:['owner']});
 const team=await api('/work-groups',{name:'Sandbox team '+suffix});
 const catalog=await api('/catalog',{name:'Sandbox equipment '+suffix,kind:'device',target:'synthetic-linen-'+suffix,ownerId:owner});
 catalog.name='Sandbox equipment '+suffix;
 const position=Math.max(0,...(await api('/sla-policies')).items.map(x=>x.position))+1;
 const policy=await api('/sla-policies',{name:'Sandbox response '+suffix,position,firstResponseMinutes:60,nextResponseMinutes:120,resolutionMinutes:480,pauseOn:[]});
 const calendar=await api('/calendars',{name:'Sandbox hours '+suffix,timezone:'UTC',weekdays:[1,2,3,4,5],startHour:9,endHour:17,holidays:[]});
 await api('/escalation-levels',{target:'resolution',level:1,offsetMinutes:0,notify:'assignee',label:'Sandbox resolution'});
 await api('/waiting-rule',{remindBusinessDays:2,resolveBusinessDays:5});
 const department=await api('/departments',{name:'Sandbox department '+suffix,kind:'it'});
 const routing=await seedSandboxRouting({api,owner,team,department,calendar,suffix});
 const role=await api('/department-roles',{departmentId:department.id,name:'Sandbox reader '+suffix,permissions:['ticket.read']});
 const recurring=await api('/recurring-work',{title:'Sandbox recurring '+suffix,body:'Original recurring instructions',ownerId:owner,tasks:[{title:'Original recurring task',ownerId:owner}],calendar:{timezone:'UTC',weekdays:[1,2,3,4,5],startHour:9,endHour:17,holidays:[]},rule:{startDate:'2027-01-01',frequency:'annual',interval:1,firstBusinessDay:false}});
 const template=await api('/lifecycle-templates',{name:'Sandbox lifecycle '+suffix,kind:'join',match:{},tasks:[{key:'prepare',title:'Prepare lifecycle equipment',assignee:{type:'group',groupId:team.id},anchor:'start',offsetDays:0,remindDays:null}]});
 const writeClick=sandboxWrite(page);
 const personal=await api('/work',{title:'synthetic-linen-608-private-title',body:'synthetic-linen-609-private-body',deduplicationKey:'synthetic-linen-'+suffix+'-excluded'});
 await page.goto(base+'/app#/sandboxes');
 await page.getByLabel('Sandbox name',{exact:true}).fill('Reviewed sandbox '+suffix);
 // The shared account control becomes icon-only at narrow widths and already carries its tooltip.
 {
  const account=page.getByRole('button',{name:'Your workspace and account',exact:true});
  await page.keyboard.press('Tab');await account.focus();
  await waitForTooltipOpacity(account, '1');
  assert.equal(await account.evaluate(e=>getComputedStyle(e,'::after').transitionDuration),'0s','Keyboard focus shows the tooltip without an animation');
  await page.getByLabel('Sandbox name',{exact:true}).focus();await page.mouse.move(0,0);await hoverTooltip(account);
 }

 await capture(page,{path:out+'/SANDBOX-001-create.png',fullPage:true});
 await page.getByRole('button',{name:'Create configuration sandbox',exact:true}).press('Enter');
 await page.waitForURL(/#\/sandboxes\/.+/);
 const id=page.url().split('/').at(-1),path='/sandboxes/'+id;
 await page.getByRole('heading',{name:'Reviewed sandbox '+suffix,exact:true}).waitFor();
 const initial=await api(path);
 assert.deepEqual((await api(path+'/masked-records')).items,[],'Personal data is excluded by default despite a production ticket');
 assert.ok(!JSON.stringify(initial).includes(personal.id));
 assert.ok(!JSON.stringify(initial).includes('synthetic-linen-609-private-body'));
 const productionBefore=await readSandboxProduction(api,suffix);
 assert.deepEqual(productionBefore,configurationValues(initial),'Native creation copies current production configuration');
 let item=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit '+catalog.name})}).first();
 await item.locator(':scope > summary').press('Enter');
 await item.getByLabel('Catalog item name',{exact:true}).fill('Reviewed equipment '+suffix);
 await item.getByRole('button',{name:'Add question',exact:true}).click();
 await item.getByLabel('Question label 1',{exact:true}).fill('Rehearsal purpose');
 await item.getByLabel('Required question 1',{exact:true}).check();
 await item.getByRole('button',{name:'Add question',exact:true}).click();
 await item.getByLabel('Question label 2',{exact:true}).fill('Loaner needed');
 await item.getByLabel('Answer type 2',{exact:true}).selectOption('checkbox');
 await item.getByLabel('Required question 2',{exact:true}).check();
 await item.getByRole('button',{name:'Add question',exact:true}).click();
 await item.getByLabel('Question label 3',{exact:true}).fill('Return date');
 await item.getByLabel('Answer type 3',{exact:true}).selectOption('date');
 await item.getByLabel('Required question 3',{exact:true}).check();
 await item.getByLabel('Show question 3 when',{exact:true}).selectOption({label:'Loaner needed'});
 await item.getByLabel('Matching answer 3',{exact:true}).fill('true');

 await capture(page,{path:out+'/SANDBOX-001-form-editor.png',fullPage:true});
 await writeClick(item.getByRole('button',{name:'Save catalog form',exact:true}),path+'/catalog/'+catalog.id,'PUT');
 item=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit Reviewed equipment '+suffix})}).first();
 await item.locator(':scope > summary').press('Enter');
 await item.getByRole('button',{name:'Add task',exact:true}).click();
 await item.getByLabel('Task title 1',{exact:true}).fill('Prepare sandbox equipment');
 await item.getByLabel('Team for task 1',{exact:true}).selectOption(team.id);
 await capture(page,{path:out+'/SANDBOX-001-task-editor.png',fullPage:true});
 await writeClick(item.getByRole('button',{name:'Save task plan',exact:true}),path+'/catalog/'+catalog.id,'PUT');
 await item.locator(':scope > summary').press('Enter');
 const approvals=item.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit sandbox approval workflow'})}).first();
 await approvals.locator(':scope > summary').press('Enter');
 await approvals.getByLabel('Require manager approval in sandbox',{exact:true}).check();
 await approvals.getByLabel('Approval business calendar',{exact:true}).selectOption({label:'Sandbox hours '+suffix+' · UTC'});
 await approvals.getByRole('button',{name:'Add approval stage',exact:true}).click();
 await approvals.getByLabel('Stage name 1',{exact:true}).fill('Reviewed sandbox approval');
 await approvals.getByLabel('Decision rule 1',{exact:true}).selectOption('all');
 await approvals.getByLabel('Application or item owner · stage 1',{exact:true}).check();
 await capture(page,{path:out+'/SANDBOX-001-approval-editor.png',fullPage:true});
 await writeClick(approvals.getByRole('button',{name:'Save approval chain',exact:true}),path+'/catalog/'+catalog.id+'/approvals','PUT');
 await item.locator(':scope > summary').press('Enter');
 await item.getByLabel(/Rehearsal purpose/).fill('synthetic-linen-456');
 await item.getByLabel('Loaner needed',{exact:true}).selectOption('false');assert.equal(await item.getByLabel(/Return date/).count(),0);
 await writeClick(item.getByRole('button',{name:'Test form',exact:true}),path+'/test-form');
 await item.getByText('Reviewed sandbox approval · Required · Every holder',{exact:true}).waitFor();
 await capture(page,{path:out+'/SANDBOX-001-approval-rehearsal.png',fullPage:true});
 await item.getByLabel(/Rehearsal purpose/).fill('synthetic-linen-457');
 await item.getByLabel('Loaner needed',{exact:true}).selectOption('true');await item.getByLabel(/Return date/).fill('2027-02-01');
 const runResponse=page.waitForResponse(r=>r.url().endsWith(path+'/runs')&&r.request().method()==='POST');
 await item.getByRole('button',{name:'Rehearse team tasks',exact:true}).click();assert.equal((await runResponse).status(),201);
 await page.getByRole('button',{name:'Complete Prepare sandbox equipment',exact:true}).waitFor();
 await capture(page,{path:out+'/SANDBOX-001-rehearsal.png',fullPage:true});
 await page.getByRole('button',{name:'Complete Prepare sandbox equipment',exact:true}).click();
 await page.getByRole('heading',{name:'Team rehearsal · completed',exact:true}).waitFor();
 let sla=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit SLA: '+policy.name})}).first();
 await sla.locator(':scope > summary').press('Enter');
 await sla.getByLabel('SLA name',{exact:true}).fill('Reviewed response '+suffix);
 await sla.getByLabel('first response minutes',{exact:true}).fill('30');
 await sla.getByLabel('priority',{exact:true}).selectOption('P3');
 await sla.getByLabel('category',{exact:true}).selectOption('hardware');
 await sla.getByLabel('Business calendar',{exact:true}).selectOption({label:'Sandbox hours '+suffix});
 await capture(page,{path:out+'/SANDBOX-001-sla-editor.png',fullPage:true});
 await writeClick(sla.getByRole('button',{name:'Save sandbox SLA',exact:true}),path+'/slas/'+policy.id,'PUT');
 for(const [family,label,field,value] of [['role','Sandbox reader '+suffix,'name','Reviewed reader '+suffix],['calendar','Sandbox hours '+suffix,'name','Reviewed hours '+suffix],['escalation','Sandbox resolution','label','Reviewed escalation '+suffix],['waiting','Waiting rule','remind business days','3']]) {
  const config=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:`Edit ${family}: ${label}`})}).first();
  await config.locator(':scope > summary').press('Enter');
  await config.getByLabel(field,{exact:true}).fill(value);
  await capture(page,{path:out+`/SANDBOX-001-${family}-editor.png`,fullPage:true});
  const response=page.waitForResponse(r=>r.url().includes(path+'/sla-configuration/'+family+'/')&&r.request().method()==='PUT');
  await config.getByRole('button',{name:'Save sandbox '+family,exact:true}).click();const saved=await response;assert.equal(saved.status(),200,await saved.text());
  const updatedLabel=family==='role'||family==='calendar'||family==='escalation'?value:label;
  const updated=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:`Edit ${family}: ${updatedLabel}`})}).first();
  await updated.locator(':scope > summary').press('Enter');
  await writeClick(updated.getByRole('button',{name:'Test sandbox '+family,exact:true}),path+'/test-configuration');
 }
 const recurringEditor=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit recurring: Sandbox recurring '+suffix})}).first();
 await recurringEditor.locator(':scope > summary').press('Enter');
 await recurringEditor.getByLabel('Recurring work title',{exact:false}).fill('Reviewed recurring '+suffix);
 await recurringEditor.getByLabel('Work to carry out',{exact:false}).fill('Reviewed recurring instructions');
 await recurringEditor.getByLabel('Duty title 1',{exact:true}).fill('Reviewed recurring task');
 await recurringEditor.getByLabel('Local creation hour',{exact:false}).fill('10');
 await recurringEditor.getByLabel('Recurring plan active',{exact:true}).uncheck();
 await capture(page,{path:out+'/SANDBOX-001-recurring-editor.png',fullPage:true});
 await writeClick(recurringEditor.getByRole('button',{name:'Save sandbox recurring',exact:true}),path+'/sla-configuration/recurring/'+recurring.id,'PUT');
 const recurringTest=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit recurring: Reviewed recurring '+suffix})}).first();
 await recurringTest.locator(':scope > summary').press('Enter');
 await writeClick(recurringTest.getByRole('button',{name:'Test sandbox recurring',exact:true}),path+'/test-configuration');
 await page.getByText('Next recurring occurrence: 2027-01-01T10:00:00.000Z. No tickets or duties were created.',{exact:true}).waitFor();
 await capture(page,{path:out+'/SANDBOX-001-recurring-rehearsal.png',fullPage:true});
 assert.equal((await api('/recurring-work')).items.find(row=>row.id===recurring.id).title,'Sandbox recurring '+suffix);
 const lifecycle=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit lifecycle: '+template.name})}).first();
 await lifecycle.locator(':scope > summary').press('Enter');
 const templateEditor=lifecycle.locator('details').first();await templateEditor.locator(':scope > summary').press('Enter');
 const taskTeam=templateEditor.getByLabel('Team for task 1',{exact:true});
 await taskTeam.locator('option[value="'+team.id+'"]').waitFor({state:'attached'});
 assert.equal(await taskTeam.inputValue(),team.id,'Editing a template retains its existing task team');
 await templateEditor.getByLabel('Template name',{exact:false}).fill('Reviewed lifecycle '+suffix);
 await templateEditor.getByLabel('Task title 1',{exact:true}).fill('Reviewed lifecycle preparation');
 await templateEditor.getByLabel('Business days from date 1',{exact:false}).fill('2');
 await capture(page,{path:out+'/SANDBOX-001-lifecycle-editor.png',fullPage:true});
 await writeClick(templateEditor.getByRole('button',{name:'Save',exact:true}),path+'/sla-configuration/lifecycle/'+template.id,'PUT');
 const testedTemplate=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Edit lifecycle: Reviewed lifecycle '+suffix})}).first();
 await testedTemplate.locator(':scope > summary').press('Enter');
 await writeClick(testedTemplate.getByRole('button',{name:'Test sandbox lifecycle',exact:true}),path+'/test-configuration');
 const lifecycleRehearsal=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Rehearse lifecycle tasks'})}).first();
 await lifecycleRehearsal.locator(':scope > summary').press('Enter');
 await lifecycleRehearsal.getByLabel('Rehearsal business calendar',{exact:true}).selectOption({label:'Reviewed hours '+suffix});
 await lifecycleRehearsal.getByLabel('Rehearsal effective instant (UTC)',{exact:true}).fill('2027-02-01T09:00');
 await writeClick(lifecycleRehearsal.getByRole('button',{name:'Preview lifecycle tasks',exact:true}),path+'/test-lifecycle');
 await lifecycleRehearsal.getByText('Preview only. No work, reminders or answers were saved. No external calls were made.',{exact:true}).waitFor();
 assert.match(await lifecycleRehearsal.innerText(),/Reviewed lifecycle preparation.*2027-02-03T09:00:00.000Z/);
 await capture(page,{path:out+'/SANDBOX-001-lifecycle-rehearsal.png',fullPage:true});
 assert.equal((await api('/lifecycle-templates')).items.find(row=>row.id===template.id).name,template.name);
 await editSandboxRouting({page,api,path,out,suffix,writeClick,routing,capture});
 const production=(await api('/catalog')).items.find(x=>x.id===catalog.id);assert.equal(production.name,catalog.name);
 assert.deepEqual(await readSandboxProduction(api,suffix),productionBefore,'All family edits and rehearsals leave production configuration unchanged');
 const isolated=await api(path);assert.ok(!JSON.stringify(isolated).includes('synthetic-linen-456'));assert.ok(!JSON.stringify(isolated).includes('synthetic-linen-457'));
 await writeClick(page.getByRole('button',{name:'Request separate owner review',exact:true}),path+'/package');
 await page.getByRole('button',{name:'Approve reviewed package',exact:true}).waitFor();
 await reviewSandboxDiff(page,isolated.differences);

 await capture(page,{path:out+'/SANDBOX-001-diff.png',fullPage:true});
 const self=page.waitForResponse(r=>r.url().endsWith(path+'/approve')&&r.request().method()==='POST');await page.getByRole('button',{name:'Approve reviewed package',exact:true}).click();assert.equal((await self).status(),403);
 await api('/login',{email:reviewerEmail,password});await page.reload();
 await page.getByRole('button',{name:'Approve reviewed package',exact:true}).waitFor();
 assert.notEqual((await api('/session')).user.id,owner,'The reviewer is a distinct signed-in owner');
 await reviewSandboxDiff(page,isolated.differences);
 await capture(page,{path:out+'/SANDBOX-001-separate-approval.png',fullPage:true});
 assert.ok((await api('/session')).principal.roles.includes('owner'));
 await writeClick(page.getByRole('button',{name:'Approve reviewed package',exact:true}),path+'/approve');
 await capture(page,{path:out+'/SANDBOX-001-promotion.png',fullPage:true});
 await writeClick(page.getByRole('button',{name:'Promote reviewed configuration',exact:true}),path+'/promote');
 const promoted=await api(path);
 assert.equal(promoted.state,'promoted');
 assert.equal(promoted.approvedBy,(await api('/session')).user.id);
 await assertSandboxProduction(api,suffix,isolated);
 await assertSandboxRoutingPromoted(api,routing);
 assert.equal((await api('/catalog')).items.find(x=>x.id===catalog.id).name,'Reviewed equipment '+suffix);
 assert.equal((await api('/catalog')).items.find(x=>x.id===catalog.id).approvals[0].name,'Reviewed sandbox approval');
 const promotedRecurring=(await api('/recurring-work')).items.find(row=>row.id===recurring.id);
 assert.equal(promotedRecurring.title,'Reviewed recurring '+suffix);
 assert.equal(promotedRecurring.next_due_at,'2027-01-01T10:00:00.000Z','Promotion recalculates the next occurrence from the reviewed calendar');
 assert.equal((await api('/lifecycle-templates')).items.find(row=>row.id===template.id).name,'Reviewed lifecycle '+suffix);
 assert.equal((await api('/department-roles')).items.find(x=>x.id===role.id).name,'Reviewed reader '+suffix);
 await capture(page,{path:out+'/SANDBOX-001-promoted.png',fullPage:true});
 const rollbackResponse=page.waitForResponse(r=>r.url().endsWith(path+'/rollback-package')&&r.request().method()==='POST');await page.getByRole('button',{name:'Request reviewed rollback',exact:true}).click();const rollback=await rollbackResponse;assert.equal(rollback.status(),201);const rollbackRow=await rollback.json();
 await page.waitForURL(new RegExp(rollbackRow.id));
 await reviewSandboxDiff(page,rollbackRow.differences);
 await capture(page,{path:out+'/SANDBOX-001-rollback-review.png',fullPage:true});
 await api('/login',{email:session.user.email,password:'Browser-proof-2026'});await page.reload();
 await reviewSandboxDiff(page,rollbackRow.differences);
 await writeClick(page.getByRole('button',{name:'Approve reviewed package',exact:true}),'/sandboxes/'+rollbackRow.id+'/approve');
 await writeClick(page.getByRole('button',{name:'Promote reviewed configuration',exact:true}),'/sandboxes/'+rollbackRow.id+'/promote');
 await assertSandboxProduction(api,suffix,initial);
 assert.equal((await api('/catalog')).items.find(x=>x.id===catalog.id).name,catalog.name);
 assert.equal((await api('/lifecycle-templates')).items.find(row=>row.id===template.id).name,template.name);
 const rolledRecurring=(await api('/recurring-work')).items.find(row=>row.id===recurring.id);
 assert.equal(rolledRecurring.title,'Sandbox recurring '+suffix);
 assert.equal(rolledRecurring.next_due_at,'2027-01-01T09:00:00.000Z','Rollback restores the original next occurrence');
 assert.deepEqual(await api('/work-routing'),routing.before,'Native reviewed rollback restores routing configuration');
 await capture(page,{path:out+'/SANDBOX-001-rolled-back.png',fullPage:true});
 const employeeEmail=`synthetic-linen-${suffix}-employee@example.test`;
 await api('/members',{name:'Sandbox employee',email:employeeEmail,password,roles:['employee']});
 await api('/login',{email:employeeEmail,password});await page.reload();
 await page.getByText('A current workspace owner is required.',{exact:true}).waitFor();
 await capture(page,{path:out+'/SANDBOX-001-scope-refusal.png',fullPage:true});
 for(const name of ['Create configuration sandbox','Request separate owner review','Approve reviewed package','Promote reviewed configuration','Request reviewed rollback'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),0);
 assert.equal(await page.getByLabel('Catalog item name',{exact:true}).count(),0);
 const refused=await page.evaluate(async({path,catalogId})=>{
  const session=await(await fetch('/api/v1/session')).json();
  const statuses=[];
  for(const [door,method,body] of [['/sandboxes','POST',{name:'Denied sandbox'}],[path+'/catalog/'+catalogId,'PUT',{revision:1,name:'Denied edit'}],[path+'/promote','POST',{revision:1}]]) {
   const response=await fetch('/api/v1'+door,{method,headers:{'Content-Type':'application/json','X-Linen-CSRF':session.csrfToken},body:JSON.stringify(body)});
   statuses.push(response.status);
  }
  return statuses;
 },{path,catalogId:catalog.id});
 assert.deepEqual(refused,[403,403,403],'An employee cannot create, edit or apply configuration through the public doors');
 // Every sandbox door must refuse the employee before reading configuration or parsing a body.
 // A malformed body and an absent resource exercise the same refusal, with no retry or status remapping.
 const denials=await page.evaluate(async({path,catalogId})=>{
  const session=await(await fetch('/api/v1/session')).json();
  const doors=[['GET','/sandboxes'],['POST','/sandboxes'],['GET',path],
   ['GET',path+'/masked-records'],['POST',path+'/masked-records'],['GET',path+'/options'],
   ['PUT',path+'/catalog/'+catalogId],['PUT',path+'/catalog/'+catalogId+'/approvals'],
   ['PUT',path+'/slas/synthetic-linen-missing'],['PUT',path+'/sla-configuration/calendar/synthetic-linen-missing'],
   ...['test-routing','test-lifecycle','test-configuration','test-form','package','approve','rollback-package','promote','runs'].map(door=>['POST',path+'/'+door]),
   ['GET',path+'/runs'],['POST',path+'/runs/synthetic-linen-missing/complete'],
   ['POST','/sandboxes/synthetic-linen-missing/promote']];
  const results=[];
  for(const [method,door] of doors){
   const response=await fetch('/api/v1'+door,{method,headers:{'Content-Type':'application/json','X-Linen-CSRF':session.csrfToken},
    ...(method==='GET'?{}:{body:'{'})});
   results.push({method,door,status:response.status,body:await response.text()});
  }
  return results;
 },{path,catalogId:catalog.id});
 assert.deepEqual(denials.map(result=>[result.status,JSON.parse(result.body).error.code]),denials.map(()=>[403,'forbidden']),
  'An employee cannot create, edit or apply configuration through the public doors: '+JSON.stringify(denials));
 await api('/login',{email:session.user.email,password:'Browser-proof-2026'});await page.reload();
 await assertSandboxProduction(api,suffix,initial);
 console.log(`PASS sandbox native configuration at ${width}: create, all included family edits and rehearsals, complete diff, separate current non-editor owner approval, promotion, reviewed rollback, keyboard and scope refusals, production readback`);
 return {session,suffix,password,catalog};
}

// The existing masked-copy and administrator journeys remain separate from the configuration lease.
export async function sandboxBoundaryJourney({page,api,base,out,session,suffix,password,catalog}) {
 const writeClick=sandboxWrite(page);
 await page.setViewportSize({width:1440,height:1000});
 await page.goto(base+'/app#/sandboxes');
 await page.getByLabel('Sandbox name',{exact:true}).fill('Masked boundary '+suffix);
 await page.getByRole('button',{name:'Create configuration sandbox',exact:true}).press('Enter');
 await page.waitForURL(/#\/sandboxes\/.+/);
 const path='/sandboxes/'+page.url().split('/').at(-1);
 const sourceTicket=await api('/work',{title:'synthetic-linen-606-private-title',body:'synthetic-linen-607-private-body',deduplicationKey:'synthetic-linen-'+suffix+'-mask'});
 await page.reload();await page.getByRole('heading',{name:'Masked boundary '+suffix,exact:true}).waitFor();
 const mask=page.locator('details').filter({has:page.locator(':scope > summary',{hasText:'Masked ticket copies'})}).first();
 await mask.locator(':scope > summary').press('Enter');
 await mask.getByText('No personal records copied.',{exact:true}).waitFor();
 await mask.getByLabel('Production ticket to mask',{exact:true}).selectOption(sourceTicket.id);
 assert.equal(await mask.getByRole('button',{name:'Copy masked ticket',exact:true}).isEnabled(),false);
 await mask.getByLabel('I choose this ticket for a fully masked copy',{exact:true}).check();
 await captureJourney(page,{path:out+'/SANDBOX-004-masked-selection.png',fullPage:true});
 const copyResponse=page.waitForResponse(r=>r.url().endsWith(path+'/masked-records')&&r.request().method()==='POST');
 await mask.getByRole('button',{name:'Copy masked ticket',exact:true}).focus();await page.keyboard.press('Enter');assert.equal((await copyResponse).status(),200);
 await mask.getByText('Inspect masked ticket 1',{exact:true}).waitFor();
 await mask.getByText('Inspect masked ticket 1',{exact:true}).press('Enter');
 const maskedFields=mask.locator('pre');assert.ok((await maskedFields.innerText()).includes('"title": "[masked]"'));assert.ok(!(await maskedFields.innerText()).includes('synthetic-linen-606-private-title'));
 await captureJourney(page,{path:out+'/SANDBOX-004-masked-read.png',fullPage:true});
 await mask.locator(':scope > summary').press('Enter');
 // A designated administrator uses the same reviewed diff, without owner data doors.
 const adminEmail=`synthetic-linen-${suffix}-admin@example.test`;
 await page.goto(base+'/app#/members');
 const memberForm=page.locator('details[data-action-path="/members"]');
 await memberForm.getByLabel(/^Name/).fill('Sandbox administrator');
 await memberForm.getByLabel(/^Work email/).fill(adminEmail);
 await memberForm.getByLabel(/^Initial password/).fill(password);
 await memberForm.getByLabel('This member is also a person',{exact:true}).uncheck();
 await memberForm.getByLabel('Sandbox administrator',{exact:true}).check();
 await captureJourney(page,{path:out+'/SANDBOX-004-owner-designation.png',fullPage:true});
 const assigned=page.waitForResponse(response=>response.url().endsWith('/api/v1/members')&&response.request().method()==='POST');
 await memberForm.getByRole('button',{name:'Save',exact:true}).focus();await page.keyboard.press('Enter');
 assert.equal((await assigned).status(),201);
 const granted=(await api('/members')).find(member=>member.email===adminEmail);
 assert.deepEqual(JSON.parse(granted.roles_json),['sandbox-admin']);
 await page.goto(base+'/app#/sandboxes');
 let adminBox=await api('/sandboxes',{name:'Administrator review '+suffix});
 const adminPath='/sandboxes/'+adminBox.id,adminItem=adminBox.items.find(item=>item.id===catalog.id);
 adminBox=await page.evaluate(async({path,revision,item,name})=>{
  const session=await(await fetch('/api/v1/session')).json();
  const response=await fetch('/api/v1'+path+'/catalog/'+item.id,{method:'PUT',headers:{'Content-Type':'application/json','X-Linen-CSRF':session.csrfToken},body:JSON.stringify({revision,name,form:item.form,tasks:item.tasks})});
  if(!response.ok)throw Error('Administrator package preparation failed: '+response.status);
  return response.json();
 },{path:adminPath,revision:adminBox.revision,item:adminItem,name:'Administrator reviewed '+suffix});
 await api(adminPath+'/package',{revision:adminBox.revision});
 await api('/login',{email:adminEmail,password});
 const adminReads=[];
 const observeAdmin=request=>{if(request.method()==='GET'&&request.url().includes('/api/v1/'))adminReads.push(new URL(request.url()).pathname)};
 page.on('request',observeAdmin);
 await page.reload();await page.goto(base+'/app#'+adminPath);
 await page.getByRole('button',{name:'Approve reviewed package',exact:true}).waitFor();
 const adminDiff=page.locator('section[aria-label="Configuration sandboxes"] > details.action-disclosure');
 assert.equal(await adminDiff.count(),1);
 assert.equal(await page.getByText('Masked ticket copies',{exact:true}).count(),0);
 await adminDiff.locator(':scope > summary').press('Enter');
 assert.match(await adminDiff.innerText(),new RegExp('Administrator reviewed '+suffix));
 assert.equal(await page.getByRole('button',{name:'Create configuration sandbox',exact:true}).count(),0);
 await captureJourney(page,{path:out+'/SANDBOX-004-administrator-review.png',fullPage:true});
 await writeClick(page.getByRole('button',{name:'Approve reviewed package',exact:true}),adminPath+'/approve');
 assert.equal(await page.getByRole('button',{name:'Promote reviewed configuration',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Request reviewed rollback',exact:true}).count(),0);
 await captureJourney(page,{path:out+'/SANDBOX-004-administrator-approved.png',fullPage:true});
 await page.getByRole('link',{name:'All sandboxes',exact:true}).click();
 await page.getByText('Open the reviewed package link shared by an owner. Administrator authority permits review and approval only.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Create configuration sandbox',exact:true}).count(),0);
 await captureJourney(page,{path:out+'/SANDBOX-004-administrator-entry.png',fullPage:true});
 await page.goto(base+'/app#'+adminPath);await page.reload();
 await page.getByText('Separate reviewer approval recorded',{exact:true}).waitFor();
 assert.ok(!adminReads.some(path=>path=== '/api/v1/sandboxes'||/\/(options|runs|catalog-values|work-groups)$/.test(path)),'Review requests no owner-only configuration doors');
 page.off('request',observeAdmin);
 await api('/login',{email:session.user.email,password:'Browser-proof-2026'});await page.reload();
 await writeClick(page.getByRole('button',{name:'Promote reviewed configuration',exact:true}),adminPath+'/promote');
 assert.equal((await api('/catalog')).items.find(item=>item.id===catalog.id).name,'Administrator reviewed '+suffix);
 const adminRollback=await api(adminPath+'/rollback-package',{revision:(await api(adminPath)).revision});
 await api('/login',{email:adminEmail,password});
 await page.reload();await page.goto(base+'/app#/sandboxes/'+adminRollback.id);
 await page.getByRole('button',{name:'Approve reviewed package',exact:true}).waitFor();
 await captureJourney(page,{path:out+'/SANDBOX-004-administrator-rollback.png',fullPage:true});
 await writeClick(page.getByRole('button',{name:'Approve reviewed package',exact:true}),'/sandboxes/'+adminRollback.id+'/approve');
 assert.equal(await page.getByRole('button',{name:'Promote reviewed configuration',exact:true}).count(),0);
 await api('/login',{email:session.user.email,password:'Browser-proof-2026'});await page.reload();
 await writeClick(page.getByRole('button',{name:'Promote reviewed configuration',exact:true}),'/sandboxes/'+adminRollback.id+'/promote');
 assert.equal((await api('/catalog')).items.find(item=>item.id===catalog.id).name,catalog.name);
}

function sandboxWrite(page) {
 return async(button,ending,method='POST')=>{
  const invalid=await button.evaluate(button=>[...(button.form?.elements??[])].filter(field=>field.willValidate&&!field.validity.valid).map(field=>({label:field.getAttribute('aria-label')||field.name||field.tagName,reason:field.validationMessage})));
  assert.deepEqual(invalid,[],'The native sandbox form is ready to submit');
  const response=page.waitForResponse(r=>r.url().endsWith(ending)&&r.request().method()===method);
  await button.press('Enter');const r=await response;assert.equal(r.status(),200,await r.text());
  const saved=await r.json();
  if(saved.id&&typeof saved.revision==='number'&&saved.state){
   await page.locator('.sandbox-space .facts').getByText(String(saved.revision),{exact:true}).waitFor();
   await page.locator('.sandbox-space .facts').getByText(saved.state,{exact:true}).waitFor();
  }
 };
}

async function reviewSandboxDiff(page,differences) {
 const disclosures=page.locator('section[aria-label="Configuration sandboxes"] > details.action-disclosure');
 await disclosures.first().waitFor();
 assert.equal(await disclosures.count(),differences.length,'Review exposes every package difference');
 for(const [index,diff] of differences.entries()) {
  const disclosure=disclosures.nth(index);
  if(await disclosure.getAttribute('open')===null)await disclosure.locator(':scope > summary').press('Enter');
  assert.equal(await disclosure.getAttribute('open'),'','Keyboard opens every before and after value');
  assert.match(await disclosure.locator(':scope > summary').innerText(),new RegExp(diff.field.replaceAll('_',' ')));
  const values=await disclosure.locator('pre').allTextContents();
  assert.deepEqual(values.map(value=>JSON.parse(value)),[diff.before,diff.after],'The complete before and after values are visible to the reviewer');
 }
}

// Copying configuration through the native create door reads production anew;
// the prior sandbox's saved draft is never used as production readback.
async function readSandboxProduction(api,suffix) {
 const current=await api('/sandboxes',{name:'Production readback '+suffix});
 return configurationValues(current);
}
function configurationValues(row) {
 // The scheduler derives next_due_at on application; the journey checks that result separately.
 const withoutRevision=rows=>rows.map(({revision,next_due_at,...value})=>value);
 return {
  items:row.items.map(({id,name,form,tasks,requiresManager,approvals,managerApproval})=>({id,name,form,tasks,requiresManager,approvals,managerApproval})),
  slas:withoutRevision(row.slas),
  families:Object.fromEntries(Object.entries(row.slaConfiguration).map(([family,rows])=>[family,withoutRevision(rows)])),
 };
}
async function assertSandboxProduction(api,suffix,expected) {
 assert.deepEqual(await readSandboxProduction(api,suffix),configurationValues(expected),'Production readback matches every included configuration field');
}

async function sandboxTicketJourney() {
  const base=process.env.LINEN_TEST_URL;
  if(!base)throw Error('Use tests/ui/run.mjs tests/ui/sandbox-journey.mjs');
  const password='synthetic-Linen-Sandbox-2026';
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});

  function responseFor(page,path,method='POST') {
   return page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1'+path&&response.request().method()===method);
  }
  async function clickWrite(page,button,path,status=200,method='POST') {
   const wait=responseFor(page,path,method);
   await button.press('Enter');
   const response=await wait,data=await response.json();
   assert.equal(response.status(),status,JSON.stringify(data));
   return data;
  }
  async function refused(page,path,body,status,code) {
   const result=await page.evaluate(async ({path,body})=>{
    const {csrfToken}=await (await fetch('/api/v1/session')).json();
    const response=await fetch('/api/v1'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Linen-CSRF':csrfToken},body:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
   },{path,body});
   assert.equal(result.status,status,JSON.stringify(result.data));
   if(code)assert.ok(JSON.stringify(result.data).includes(code),JSON.stringify(result.data));
  }

  try {
   const owner=await browser.newPage(),reviewer=await browser.newPage(),employee=await browser.newPage();
   const errors=[];
   for(const page of [owner,reviewer,employee])page.on('pageerror',error=>errors.push(String(error)));
   await owner.goto(base+'/app');
   await owner.getByLabel('Your name').fill('Avery Morgan');
   await owner.getByLabel('Workspace name').fill('Northstar Studio');
   await owner.getByLabel('Work email').fill('avery@northstar.example');
   await owner.getByLabel('Password',{exact:true}).fill(password);
   await owner.getByRole('button',{name:'Create workspace'}).click();
   await owner.getByRole('heading',{name:'Requests',exact:true}).waitFor();
   await finishFirstRun(owner,base);
   const api=apiFor(owner),employeeApi=apiFor(employee),reviewApi=apiFor(reviewer);
   await api('/members',{name:'Riley Reviewer',email:'riley@northstar.example',password,roles:['owner']});
   await api('/members',{name:'Jordan Employee',email:'jordan@northstar.example',password,roles:['employee']});
   await signIn(reviewer,base,'riley@northstar.example',password);
   await signIn(employee,base,'jordan@northstar.example',password);

   for(const width of [1440,390]) {
    await Promise.all([owner,reviewer,employee].map(page=>page.setViewportSize({width,height:900})));
    const originalReply='We received your request.';
    const updatedReply='We checked your request and are preparing a replacement.';
    const work=(title,kind='request')=>employeeApi('/work',{title,body:'My display needs a replacement cable.',kind,deduplicationKey:crypto.randomUUID()});
    const original=await work('Existing ticket '+width),frozen=await api('/work/'+original.id);
    await owner.goto(base+'/app#/work/'+original.id);
    const scenario=await action(owner,'Create a workspace reply scenario',{name:'Workspace reply '+width,reply:originalReply},'/work-scenarios','Save workspace scenario',201);
    assert.deepEqual(await api('/work/'+original.id),frozen);
    const privateScenario=await reviewApi('/work-scenarios',{name:'Reviewer’s private reply '+width,scope:'author',steps:{message:{visibility:'public',body:'Private configuration'}}});
    await owner.goto(base+'/app#/notifications');
    await owner.getByRole('heading',{name:'Rules, templates & preferences'}).waitFor();
    await owner.getByLabel('Edit an existing template').selectOption('');
    const template=await action(owner,'New notification template',{name:'Public update '+width,subject:'Update on {{ticket.title}}',body:'Hi {{requester.first_name}}, there is a reply.',reason:'Public update template'},'/notification-templates','Save notification template',201);
    await owner.getByLabel('Rule recipient type').selectOption('field');
    const rule=await action(owner,'Add a notification rule',{name:'Requester copy '+width,event:'ticket.public_update',channel:'portal',recipient:'requester',templateId:template.id,enabled:false,consent:true,reason:'Await review before enabling'},'/notification-rules','Save notification rule',201);
    const unchangedRule=await api('/notification-rules',{revision:0,name:'Other rule '+width,event:rule.event,channel:rule.channel,conditions:{state:'open',kind:'question'},recipients:rule.recipients,templateId:template.id,mandatory:false,enabled:false,reason:'Unrelated portal rule'});
    const inbox=await employeeApi('/notification-inbox');
    const sandboxName='Reviewed ticket rehearsal '+width;
    await owner.goto(base+'/app#/sandboxes');
    await owner.getByLabel('Sandbox name').fill(sandboxName);
    const draft=await clickWrite(owner,owner.getByRole('button',{name:'Create configuration sandbox'}),'/sandboxes',201);
    const path='/sandboxes/'+draft.id;
    await owner.waitForURL('**#'+path);
    assert.ok(!JSON.stringify(draft.tickets).includes(privateScenario.id));
    assert.ok(!JSON.stringify(draft.tickets).includes(original.id));
    const sample={scenarioId:scenario.id,ruleId:rule.id,sample:{kind:'request',state:'open'}};
    await refused(owner,path+'/test-ticket',{...sample,revision:draft.revision,scenarioId:privateScenario.id},404,'sandbox_ticket_configuration');
    await refused(employee,path+'/test-ticket',{...sample,revision:draft.revision},403,'forbidden');

    const unchangedEditor=owner.locator('details').filter({has:owner.getByText('Edit portal rule: '+unchangedRule.name,{exact:true})});
    await unchangedEditor.locator('summary').press('Enter');
    const unchanged=await clickWrite(owner,unchangedEditor.getByRole('button',{name:'Save sandbox portal rule'}),path+'/ticket-configuration/portal-rule/'+unchangedRule.id,200,'PUT');
    assert.deepEqual(unchanged,draft,'Reserializing conditions should leave the draft unchanged');

    const scenarioEditor=owner.locator('details').filter({has:owner.getByText('Edit ticket scenario: '+scenario.name,{exact:true})});
    await scenarioEditor.locator('summary').press('Enter');
    await scenarioEditor.getByLabel('Public reply').fill(updatedReply);
    await clickWrite(owner,scenarioEditor.getByRole('button',{name:'Save sandbox ticket scenario'}),path+'/ticket-configuration/scenario/'+scenario.id,200,'PUT');
    const ruleEditor=owner.locator('details').filter({has:owner.getByText('Edit portal rule: '+rule.name,{exact:true})});
    await ruleEditor.locator('summary').press('Enter');
    await ruleEditor.getByLabel('Match ticket kind').selectOption('request');
    await ruleEditor.getByLabel('Enable requester portal notification').check();
    const edited=await clickWrite(owner,ruleEditor.getByRole('button',{name:'Save sandbox portal rule'}),path+'/ticket-configuration/portal-rule/'+rule.id,200,'PUT');
    assert.deepEqual(edited.differences.map(diff=>diff.field),['public reply','conditions','enabled']);
    const rehearsal=owner.locator('details').filter({has:owner.getByText('Rehearse ticket scenario and portal rule',{exact:true})});
    await rehearsal.locator('summary').press('Enter');
    await rehearsal.getByLabel('Scenario to rehearse').selectOption(scenario.id);
    await rehearsal.getByLabel('Portal rule to rehearse').selectOption(rule.id);
    await rehearsal.getByLabel('Sample ticket kind').selectOption('incident');
    const rehearseButton=rehearsal.getByRole('button',{name:'Rehearse ticket and notification'});
    await clickWrite(owner,rehearseButton,path+'/test-ticket');
    await rehearsal.getByText('The sample ticket does not match the portal rule.').waitFor();
    await rehearsal.getByLabel('Sample ticket kind').selectOption('request');
    await rehearsal.getByLabel('Sample requester language').fill('es-US');
    await clickWrite(owner,rehearseButton,path+'/test-ticket');
    await rehearsal.getByText('The template language (en-US) does not match the sample requester’s preference (es-US).').waitFor();
    await rehearsal.getByLabel('Sample requester language').fill('en-US');
    await clickWrite(owner,rehearseButton,path+'/test-ticket');
    await rehearsal.getByText(updatedReply,{exact:true}).waitFor();
    await rehearsal.getByText('Update on Sample ticket',{exact:true}).waitFor();
    await rehearsal.getByText('Hi Sam, there is a reply.',{exact:true}).waitFor();
    assert.equal(await owner.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(await api(path),edited,'The rehearsal leaves the sandbox revision and draft unchanged');
    assert.deepEqual(await api('/work/'+original.id),frozen);
    assert.deepEqual(await employeeApi('/notification-inbox'),inbox);

    const requestReview=owner.getByRole('button',{name:'Request separate owner review'});
    const selfApprove=owner.getByRole('button',{name:'Approve reviewed package'});
    const apply=owner.getByRole('button',{name:'Promote reviewed configuration'});
    async function review(row) {
     assert.equal(row.tickets,null,'Review does not expose the draft configuration');
     assert.deepEqual(row.reviewedPortalRules.map(rule=>rule.id),[rule.id]);
     await reviewer.goto(base+'/app#/sandboxes/'+row.id);
     for(const label of ['ticket scenario','portal notification rule']) {
      const diff=reviewer.getByText(new RegExp('^'+label+' ·')).first();
      await diff.press('Enter');
      await diff.locator('..').getByRole('heading',{name:'Before',exact:true}).waitFor();
      await diff.locator('..').getByRole('heading',{name:'After',exact:true}).waitFor();
     }
     const notice=reviewer.getByText('Portal message for '+rule.name,{exact:true});
     await notice.press('Enter');
     await notice.locator('..').getByText(template.subject,{exact:true}).waitFor();
     await notice.locator('..').getByText(template.body,{exact:true}).waitFor();
     await clickWrite(reviewer,reviewer.getByRole('button',{name:'Approve reviewed package'}),'/sandboxes/'+row.id+'/approve');
    }
    async function runLive(ticket,reply,portalExpected) {
     await owner.goto(base+'/app#/work/'+ticket.id);
     const panel=owner.getByRole('region',{name:'Scenarios'});
     await panel.getByRole('combobox').selectOption(scenario.id);
     await clickWrite(owner,panel.getByRole('button',{name:'Run scenario'}),'/work/'+ticket.id+'/scenario-runs');
     assert.ok((await api('/work/'+ticket.id)).messages.some(message=>message.visibility==='public'&&message.body===reply));
     const items=(await employeeApi('/notification-inbox')).items.filter(item=>item.workId===ticket.id);
     assert.equal(items.filter(item=>item.event==='ticket.received').length,1,'The built-in receipt survives the scenario reply');
     const updates=items.filter(item=>item.event==='ticket.public_update');
     assert.equal(updates.length,portalExpected?1:0);
     if(portalExpected)assert.equal(updates[0].body,'Hi Jordan, there is a reply.');
    }

    const requested=await clickWrite(owner,requestReview,path+'/package');
    const reviewDenied=await clickWrite(owner,selfApprove,path+'/approve',403);
    assert.ok(JSON.stringify(reviewDenied).includes('sandbox_separate_approver'));
    await refused(owner,path+'/promote',{revision:requested.revision,portalConsent:true},409,'sandbox_changed');
    await review(requested);
    await runLive(await work('Approved but not applied '+width),originalReply,false);
    await owner.goto(base+'/app#'+path);
    await apply.waitFor();
    assert.equal(await apply.isDisabled(),true);
    await refused(owner,path+'/promote',{revision:requested.revision+1},422,'notification_consent');
    await owner.getByLabel('I consent to enabling the reviewed portal notifications').check();
    const promoted=await clickWrite(owner,apply,path+'/promote');
    assert.equal(promoted.state,'promoted');
    assert.deepEqual(await api('/work/'+original.id),frozen);
    const notified=await work('Promoted ticket '+width);
    await runLive(notified,updatedReply,true);
    await runLive(await work('Unmatched incident '+width,'incident'),updatedReply,false);
    await employee.goto(base+'/app#/preferences');
    await employee.reload();
    await employee.getByRole('region',{name:'Your notification inbox'}).getByText('Update on Promoted ticket '+width,{exact:true}).waitFor();
    const {rules}=await api('/notification-config');
    const active=rules.find(item=>item.id===rule.id);
    assert.deepEqual([active.revision,active.enabled,active.conditions],[2,true,{kind:'request'}]);
    assert.equal(rules.find(item=>item.id===unchangedRule.id).revision,1);

    await owner.goto(base+'/app#'+path);
    const rollback=await clickWrite(owner,owner.getByRole('button',{name:'Request reviewed rollback'}),path+'/rollback-package',201);
    const rollbackPath='/sandboxes/'+rollback.id;
    await owner.waitForURL('**#'+rollbackPath);
    await clickWrite(owner,selfApprove,rollbackPath+'/approve',403);
    await refused(owner,rollbackPath+'/promote',{revision:rollback.revision},409,'sandbox_changed');
    await review(rollback);
    await runLive(await work('Rollback approved but not applied '+width),updatedReply,true);
    await owner.goto(base+'/app#'+rollbackPath);
    await clickWrite(owner,apply,rollbackPath+'/promote');
    await runLive(await work('Rolled-back ticket '+width),originalReply,false);
    assert.deepEqual(await api('/work/'+original.id),frozen);
    const restored=(await api('/notification-config')).rules.find(item=>item.id===rule.id);
    assert.deepEqual([restored.revision,restored.enabled,restored.conditions],[3,false,{}]);
    assert.ok((await api('/work-scenarios')).items.some(item=>item.id===scenario.id&&item.revision===3&&item.steps.message.body===originalReply));
    const audit=(await api('/audit-events?action=sandbox.promoted')).events;
    assert.ok(audit.some(event=>event.target===draft.id));
    assert.ok(audit.some(event=>event.target===rollback.id));

    if(width===390) {
     const stale=await api('/sandboxes',{name:'Stale ticket rehearsal'}),stalePath='/sandboxes/'+stale.id;
     const scenarioDraft=await api(stalePath+'/ticket-configuration/scenario/'+scenario.id,{revision:stale.revision,name:scenario.name,reply:'A stale draft reply.'},'PUT');
     const ruleDraft=await api(stalePath+'/ticket-configuration/portal-rule/'+rule.id,{revision:scenarioDraft.revision,name:'Staged rule name',enabled:false,conditions:{}},'PUT');
     const packageRow=await api(stalePath+'/package',{revision:ruleDraft.revision});
     const approved=await reviewApi(stalePath+'/approve',{revision:packageRow.revision});
     const replacement=await api('/notification-rules',{id:rule.id,revision:restored.revision,name:'Current rule name',event:rule.event,channel:rule.channel,conditions:{},recipients:rule.recipients,templateId:rule.templateId,mandatory:false,enabled:false,reason:'Concurrent live rule edit'});
     await refused(owner,stalePath+'/promote',{revision:approved.revision},409,'production_changed');
     assert.equal((await api(stalePath)).state,'approved');
     const liveRule=(await api('/notification-config')).rules.find(item=>item.id===rule.id);
     assert.equal(liveRule.revision,replacement.revision);
     assert.equal(liveRule.name,replacement.name);
     await runLive(await work('Stale package refused'),originalReply,false);
     assert.ok(!(await api('/audit-events?action=sandbox.promoted')).events.some(event=>event.target===stale.id));
    }
   }
   assert.deepEqual(errors,[]);
   console.log('PASS sandbox ticket scenario, sample portal rule and independently reviewed promotion and rollback at 1440 and 390 px');
  } finally {
   await browser.close();
  }
}

if (import.meta.main && process.argv[2] === 'ticket-rehearsal') await sandboxTicketJourney();
