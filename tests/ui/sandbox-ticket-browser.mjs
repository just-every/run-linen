import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {action,apiFor,finishFirstRun,signIn} from './connected-helpers.mjs';

const base=process.env.LINEN_TEST_URL;
if(!base)throw Error('Use tests/ui/run.mjs tests/ui/sandbox-ticket-browser.mjs');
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
   assert.equal(items.length,portalExpected?1:0);
   if(portalExpected)assert.equal(items[0].body,'Hi Jordan, there is a reply.');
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
