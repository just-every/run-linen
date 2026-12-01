import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { action, fields, local, later, signIn, apiFor, requestWork, finishFirstRun } from './connected-helpers.mjs';
import { nativeCreate } from './native-regressions.mjs';
import { captureJourney } from './viewport-evidence.mjs';

async function newChange(env,title,person) {
  const {page,base,serviceId,deployment,probe}=env;
  await page.goto(base+'/app#/changes');await page.getByText('Add change',{exact:true}).click();
  const form=page.locator('details').filter({has:page.locator('summary').getByText('Add change',{exact:true})});
  await fields(form,{title,service:serviceId,risk:'Bounded fixture repair; rollback may fail',impact:'Restore the selected renewal cohort',windowStart:local(-60000),windowEnd:local(3600000),cohorts:person,canaryCohorts:person,beneficiary:person,release:'claims-canonical',compensationRelease:'claims-legacy'});
  await form.getByLabel('Deployment connection').selectOption(deployment.id);await form.getByLabel('Deployment target').selectOption('orders');await form.getByLabel('Workflow verifier').selectOption(probe.id);
  const response=page.waitForResponse(r=>r.url().endsWith('/changes')&&r.request().method()==='POST');await form.getByRole('button',{name:'Save change draft'}).click();const r=await response;assert.equal(r.status(),201);const change=await r.json();await page.waitForURL(/#\/changes\/.+/);return change;
}
async function authorize(env,change) {
  const {page,base,issuerApi,deployment,probe}=env,uid=(await env.api('/session')).principal.userId,refs=[];
  for(const phase of ['canary','rollout','compensate']){
    const impl=phase==='compensate'?change.data.compensation:change.data.implementation;
    const payload={...impl.payload,phase,cohorts:change.data.cohorts,implementationRevision:change.data.implementationRevision};
    const g=await issuerApi('/grants',{principalId:uid,beneficiaryId:impl.beneficiaryId,action:'deployment.'+phase,actionVersion:1,target:'orders',connectionId:deployment.id,validFrom:later(-60000),validUntil:later(3600000),maxUses:10,conditions:{payloadHash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')},verifierConnectionId:probe.id});refs.push({...g,phase});
  }
  await page.goto(base+'/app#/changes/'+change.id);return action(page,'Record current change authority',{reason:'Scoped exact fixture release and separate compensation authority',...Object.fromEntries(refs.map(ref=>[ref.phase,ref.id]))},'/authorize');
}
async function phase(env,changeId,name) {
  const {page,base}=env;await page.goto(base+'/app#/changes/'+changeId);
  let r=await action(page,'Run a controlled change phase',{phase:name},'/dispatch');await page.reload();
  const invocation=r.data.invocations.at(-1);assert.ok(invocation.executionId);
  r=await action(page,'Verify an actual invocation',{invocationId:invocation.id},'/verify');return r;
}
export async function connectedChanges(env) {
  await developmentJourney(env);
  const {page,api,base,out,fixture,tick,until,commitmentId,serviceId,employee}=env,uid=(await api('/session')).principal.userId;
  const incidentId=await nativeCreate(page,base,'incidents','Add incident',{'What is happening?':'Renewal orders interrupted in two cohorts','Who may see this?':'workspace','Affected service':serviceId,'Impact on people’s work':'London new sessions and Sydney existing sessions need separate checks','Affected groups':uid+'\n'+employee.id});
  for(const hypothesis of ['Rotated claim regression','Independent route degradation']){await action(page,'Assign a scoped diagnostic',{assignee:uid,scope:'Read declared independent fixture probes only',hypothesis,budget:2},'/diagnostics');await page.reload()}
  await page.getByText('Operator research & scoped diagnostics',{exact:true}).click();
  await page.locator('details').filter({has:page.getByText('Operator research & scoped diagnostics',{exact:true})}).getByText('Rotated claim regression',{exact:true}).waitFor();
  await captureJourney(page,{path:out+'/J4-rival-native-diagnostics.png',fullPage:true});
  await page.goto(base+'/app#/connections');
  const reasoning=page.locator('.connection-record').filter({has:page.getByRole('heading',{name:'Fixture reasoning revised',exact:true})});
  const checked=page.waitForResponse(r=>r.url().endsWith('/connections/'+env.model.id+'/test'));await reasoning.getByRole('button',{name:'Check connection',exact:true}).click();assert.equal((await checked).status(),200);
  await fixture({serviceId});
  const employeeContext=await env.browser.newContext({timezoneId:'UTC'}),employeePage=await employeeContext.newPage();
  await signIn(employeePage,base,'avery@example.test');const employeeApi=apiFor(employeePage);
  const employeeWork=await requestWork(employeePage,base,'My renewal orders fail in the Sydney session');
  await until(async()=> (await employeeApi('/work/'+employeeWork)).work.kind==='incident','native employee service classification');
  assert.ok((await api('/incidents/'+incidentId)).data.links.some(l=>l.employeeIncidentId===employeeWork));
  const first=await newChange(env,'Remove recurring claims bridge for London',uid);
  // CHANGE-002: the change shows its score, band, factors and the path the band selected.
  assert.ok(first.data.riskScore.factors.some(f=>f.factor==='production'));assert.equal(first.data.approvalPath,first.data.riskScore.band==='low'?'change-manager':'cab');
  await page.goto(base+'/app#/changes/'+first.id);await page.reload();
  await page.getByText(`${first.data.riskScore.score} · ${first.data.riskScore.band}`,{exact:true}).waitFor();
  await captureJourney(page,{path:out+'/CHANGE-002-risk-score.png',fullPage:true});
  await authorize(env,first);
  const conflict=await newChange(env,'Conflicting London release window',uid);await authorize(env,conflict);
  await page.goto(base+'/app#/changes/'+first.id);
  const denied=await action(page,'Run a controlled change phase',{phase:'canary'},'/dispatch','Save',409);assert.equal(denied.error.code,'conflicting_change');
  const writesBefore=(await (await fetch(base+'/__fixture/evidence')).json()).calls.filter(c=>c.kind==='deployment-write').length;
  await page.goto(base+'/app#/changes/'+conflict.id);
  const amended=await action(page,'Advanced: amend the implementation',{implementation:conflict.data.implementation,risk:'Defer conflicting repair',impact:'Keep draft pending current scope'},'/changes/'+conflict.id);
  assert.equal(amended.data.state,'draft');assert.equal(amended.data.authorizations.length,0);assert.equal(amended.data.priorAuthorizations.length,1);
  await action(page,'Run a controlled change phase',{phase:'canary'},'/dispatch','Save',409);
  assert.equal((await (await fetch(base+'/__fixture/evidence')).json()).calls.filter(c=>c.kind==='deployment-write').length,writesBefore);
  await captureJourney(page,{path:out+'/J4-conflict-and-invalidated-authority.png',fullPage:true});
  await fixture({repaired:false,healthyCohort:null,engineering:false});
  await page.goto(base+'/app#/commitments/'+commitmentId);await action(page,'Observe this commitment now',{},'/observe','Run scoped observations');
  await page.goto(base+'/app#/simplifications');
  const simplification=await action(page,'Propose a measurable simplification',{commitmentId,changeId:first.id,redesign:'Remove the claims translation bridge and consume canonical claims directly',continuedRepair:'Continue emergency bridge patches after each identity rotation',baselineFrom:local(-3600000)},'/simplifications','Save',201);
  assert.equal(simplification.data.baselineBasis,'machine_observed');
  await until(async()=> (await api('/changes/'+first.id)).data.state==='verified','preauthorised redesign canary and rollout');
  await tick();
  let incident=await api('/incidents/'+incidentId);assert.equal(incident.data.status,'partially-restored');assert.deepEqual(incident.data.unresolvedCohorts,[employee.id]);
  await page.goto(base+'/app#/incidents/'+incidentId);await page.getByText('Avery Colleague',{exact:true}).waitFor();
  await captureJourney(page,{path:out+'/J4-London-recovered-Sydney-unknown.png',fullPage:true});
  await page.goto(base+'/app#/simplifications/'+simplification.id);
  const measured=await action(page,'Measure the resulting service',{},'/measure');assert.equal(measured.state,'measuring');assert.ok(measured.data.machineMeasurement.totals.exposure>0);assert.equal(measured.data.comparison.avoidedCostUsd,null);assert.ok(measured.data.machineMeasurement.coverage.excluded.includes('human effort'));
  await page.reload();
  await page.getByText('Full evidence, versions and remaining uncertainty', { exact: true }).press('Enter');
  const exposure = page.getByText('Machine measurement · Totals · Exposure', { exact: true });
  assert.equal(await exposure.locator('xpath=following-sibling::dd').innerText(), String(measured.data.machineMeasurement.totals.exposure));
  await captureJourney(page,{path:out+'/J6-total-work-limits.png',fullPage:true});
  const second=await newChange(env,'Restore Sydney cohort with independent verification',employee.id);await authorize(env,second);
  assert.equal((await phase(env,second.id,'canary')).data.state,'canary-verified');
  assert.equal((await phase(env,second.id,'rollout')).data.state,'verified');
  await tick();incident=await api('/incidents/'+incidentId);assert.equal(incident.data.status,'restored');assert.deepEqual(incident.data.unresolvedCohorts,[]);
  await page.goto(base+'/app#/incidents/'+incidentId);await captureJourney(page,{path:out+'/J4-distinct-cohort-recovery.png',fullPage:true});
  // This tab has shown the conversation since the request was made, so a same-URL goto is a hash no-op
  // and its revision can be up to one 10s poll stale; open the current conversation before acting.
  await employeePage.reload();
  await employeePage.getByRole('button',{name:'Still not working?',exact:true}).click();await employeePage.getByLabel('What is happening?',{exact:true}).fill('The shared checks recovered, but my existing session still cannot submit. Keep this individual incident open.');
  const corrected=employeePage.waitForResponse(r=>r.url().endsWith('/work/'+employeeWork+'/commands'));await employeePage.getByRole('button',{name:'Save to this conversation',exact:true}).click();assert.equal((await corrected).status(),200);
  assert.equal((await employeeApi('/work/'+employeeWork)).work.state,'open');assert.equal((await api('/incidents/'+incidentId)).data.status,'restored');
  await captureJourney(employeePage,{path:out+'/J4-employee-correction-retains-own-incident.png',fullPage:true});await employeeContext.close();
  const problematic=await newChange(env,'Bounded repair with failed rollback',uid);await authorize(env,problematic);
  await fixture({partial:true,repaired:false,probeUnknown:true});
  const uncertain=await phase(env,problematic.id,'canary');assert.equal(uncertain.data.state,'unresolved');assert.ok(uncertain.data.invocations[0].unknownCohorts.includes(uid));
  await fixture({probeUnknown:false,failedRollback:true});
  const rollback=await phase(env,problematic.id,'compensate');assert.equal(rollback.data.state,'compensation-incomplete');
  const operationId=rollback.data.invocations.at(-1).executionId;
  await page.goto(base+'/app#/operations');
  const opCard=page.locator('.connection-record').filter({has:page.locator('.evidence').filter({hasText:operationId})});
  // Locate the operation by the durable evidence identity, then use its actual takeover button.
  const takeover=opCard.locator('details').filter({has:page.locator('summary').getByText('Take over this operation',{exact:true})});
  await takeover.locator('summary').click();await takeover.getByLabel('Reason and accountable next step').fill('Rollback incomplete; named operator retains reconciliation duty.');
  const taken=page.waitForResponse(r=>r.url().endsWith('/operations/'+operationId+'/takeover'));await takeover.getByRole('button',{name:'Save',exact:true}).click();assert.equal((await taken).status(),200);
  const op=(await api('/operations')).find(o=>o.id===operationId);assert.ok(['unknown','cancel_requested','cancelled'].includes(op.state));assert.ok(op.cancel_requested);
  await captureJourney(page,{path:out+'/J4-failed-rollback-takeover.png',fullPage:true});
  // Actual native delivery click now has a submitted provider receipt to reconcile.
  await page.goto(base+'/app#/incidents/'+incidentId);
  await action(page,'Share an audience-scoped update',{message:'Both cohorts verified; the separate rollback obligation remains owned.',recipientIds:uid},'/updates');
  await tick();const notice=(await api('/service-notifications')).items.find(n=>n.record_id===incidentId&&n.state==='submitted');assert.ok(notice);
  await page.goto(base+'/app#/notifications');
  const card=page.locator('.connection-record').filter({has:page.locator('.evidence').filter({hasText:notice.id})});
  const reconcile=card.locator('details').filter({has:page.locator('summary').getByText('Reconcile delivery failure',{exact:true})});await reconcile.locator('summary').click();
  const response=page.waitForResponse(r=>r.url().endsWith('/service-notifications/'+notice.id+'/reconcile'));await reconcile.getByRole('button',{name:'Check actual delivery'}).click();assert.equal((await response).status(),200);
  assert.equal((await api('/service-notifications')).items.find(n=>n.id===notice.id).state,'delivered');
  await captureJourney(page,{path:out+'/J4-native-delivery-readback.png',fullPage:true});
}

export async function postImplementationReview(env) {
  const { api, base, browser, fixture, out } = env;
  const owner = (await api('/session')).principal.userId;
  const email = 'review-operator@example.test';
  const reviewer = await api('/members', { name: 'Change review operator', email, password: 'synthetic-Connected-browser-2026', roles: ['operator'] });
  const service = await api('/services', {
    name: 'Production sign-in', description: 'Employee sign-in', businessImpact: 'Employees need new sessions',
    source: 'Fixture service register', observedAt: later(0),
  });
  const signingSecret = randomBytes(32).toString('hex');
  const connection = await api('/connections', {
    provider: 'monitoring-webhook', name: 'Signed Uptime review fixture', config: {}, secret: JSON.stringify({ signingSecret }),
  });
  const checked = await api(`/connections/${connection.id}/test`, { revision: 1 });
  assert.equal(checked.status, 'inbound-unobserved');
  const externalMonitorId = 'synthetic-linen-pir-check';
  const check = await api('/monitors', {
    name: 'Production HTTPS sign-in', source: 'uptime', externalMonitorId, priority: 'P1',
    serviceId: service.id, connectionId: connection.id, freshnessMs: 60000, cohorts: [reviewer.id],
  });
  await api('/oncall-rotations', {
    serviceId: service.id, startsAt: later(-60000), endsAt: later(3600000), recipientIds: [owner],
  });
  const observationWindowMs = 15_000;
  async function send(kind, id, observedAt) {
    const body = JSON.stringify({ schemaVersion: 2, monitorId: externalMonitorId, kind, id, observedAt });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', signingSecret).update(timestamp + '.' + body).digest('base64url');
    const response = await fetch(base + `/api/v1/webhooks/monitoring/${check.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-lamp-timestamp': timestamp, 'x-lamp-signature': signature },
      body,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    assert.equal(result.stale, false);
    assert.equal(result.outOfOrder, false);
    return result.status;
  }

  const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1440, height: 1000 } });
  try {
    const operator = await context.newPage();
    await signIn(operator, base, email);
    // Use a separate beneficiary because the earlier failed rollback still fences its own resource.
    const draft = await newChange({ ...env, serviceId: service.id }, 'Replace the sign-in bridge', reviewer.id);
    const path = `/changes/${draft.id}`;
    await operator.goto(base + '/app#' + path);
    const edited = await action(operator, 'Edit watching checks', {
      monitorIds: [check.id], observationWindowSeconds: observationWindowMs / 1000,
    }, path, 'Save watching checks');
    assert.deepEqual(edited.data.monitorIds, [check.id]);
    assert.equal(edited.data.observationWindowMs, observationWindowMs);
    await operator.reload();
    await operator.getByText('Edit watching checks', { exact: true }).click();
    assert.equal(await operator.getByRole('checkbox', { name: check.data.name, exact: true }).isChecked(), true);

    await fixture({ partial: false, probeUnknown: false, failedRollback: false, failDeployment: false });
    await env.page.reload();
    await authorize(env, edited);
    const canary = await phase(env, draft.id, 'canary');
    assert.equal(canary.data.state, 'canary-verified');
    const failureId = 'synthetic-linen-pir-failed';
    const recoveryId = 'synthetic-linen-pir-recovered';
    const healthyId = 'synthetic-linen-pir-window';
    const failureAt = Date.parse(canary.data.implementationStartedAt) + 1;
    assert.equal(await send('trigger', failureId, failureAt), 'failed');
    await api('/services/process-due', {});
    const incident = (await api('/incidents')).items.find(item => item.data.monitorId === check.id);
    assert.equal(incident.data.suspectedChanges.find(cause => cause.changeId === draft.id).state, 'suspected');
    assert.deepEqual(incident.data.onCallRecipients, [owner]);
    assert.ok((await api('/service-notifications')).items.some(item => item.record_id === incident.id && item.kind === 'oncall-page'));
    await api(`/incidents/${incident.id}/change-cause`, {
      revision: incident.revision, changeId: draft.id, decision: 'confirmed',
      evidenceIds: [failureId, canary.data.invocations.at(-1).executionId],
      reason: 'The signed check failed during the new sign-in canary.',
    });
    const rollback = await phase(env, draft.id, 'compensate');
    assert.equal(rollback.data.state, 'compensated');
    const rollbackInvocation = rollback.data.invocations.at(-1);
    assert.equal(rollbackInvocation.state, 'verified');
    assert.ok(rollbackInvocation.evidenceIds.length);

    const summary = 'The sign-in canary caused the incident. The previous release was restored and verified.';
    const close = expected => action(operator, 'Close review', { summary }, path + '/review', 'Close post-implementation review', expected);
    await operator.reload();
    assert.equal((await close(409)).error.code, 'change_health_unready');
    const review = operator.getByRole('region', { name: 'Post-implementation review', exact: true });
    await review.getByRole('alert').getByText(/do not yet prove the observation window/).waitFor();
    assert.equal((await api(path)).data.postImplementationReview, undefined);

    const recoveredAt = Date.now();
    assert.equal(await send('recovery', recoveryId, recoveredAt), 'healthy');
    assert.equal((await close(409)).error.code, 'change_health_unready', 'One recovery event cannot prove the window');
    await new Promise(resolve => setTimeout(resolve, Math.max(0, recoveredAt + observationWindowMs - Date.now())));
    assert.equal(await send('recovery', healthyId, Date.now()), 'healthy');
    assert.equal((await close(409)).error.code, 'change_health_unready', 'The linked incident needs its recorded recovery');
    await api('/services/process-due', {});
    const recovered = await api('/incidents/' + incident.id);
    const deploymentWrites = async () => (await (await fetch(base + '/__fixture/evidence')).json()).calls.filter(call => call.kind === 'deployment-write').length;
    const writesBefore = await deploymentWrites();
    const closed = await close(200);
    assert.equal(await deploymentWrites(), writesBefore, 'Closing the review does not dispatch any provider effect');
    assert.equal(closed.data.state, 'compensated');
    assert.equal(closed.data.reviewState, 'closed');
    const recorded = closed.data.postImplementationReview;
    assert.equal(recorded.outcome, 'failed');
    assert.deepEqual(recorded.incidentIds, [incident.id]);
    assert.equal(recorded.incidentSources[0].revision, recovered.revision);
    assert.deepEqual(recorded.incidentSources[0].monitorEvents.map(event => event.id), [failureId, recoveryId]);
    assert.deepEqual(recorded.healthEvidence.checks[0].eventIds, [healthyId, recoveryId]);
    assert.deepEqual(recorded.backouts[0].evidenceIds, rollbackInvocation.evidenceIds);
    const operatorApi = apiFor(operator);
    const replay = await operatorApi(path + '/review', { revision: rollback.revision, summary });
    assert.equal(replay.revision, closed.revision);
    assert.deepEqual(replay.data.postImplementationReview, recorded);
    await assert.rejects(operatorApi(path + '/dispatch', {
      revision: closed.revision, phase: 'compensate', idempotencyKey: 'synthetic-linen-pir-post-close',
    }), /change_review_closed/);
    assert.equal(await deploymentWrites(), writesBefore);

    await operator.reload();
    await review.getByText(summary, { exact: true }).waitFor();
    const incidentLink = review.getByRole('link', { name: incident.data.title, exact: true });
    assert.equal(await incidentLink.getAttribute('href'), '#/incidents/' + incident.id);
    await review.getByText(/Uptime failure/).getByText(failureId, { exact: true }).waitFor();
    await review.getByText(/Uptime recovery/).getByText(recoveryId, { exact: true }).waitFor();
    await review.getByText(/Verified rollback/).getByText(rollbackInvocation.id, { exact: true }).waitFor();
    await review.getByText('Health evidence', { exact: true }).click();
    await review.getByText(healthyId, { exact: true }).waitFor();
    await captureJourney(operator, { path: out + '/CHANGE-010-closed-review.png', fullPage: true });

    const report = await api('/operations-kpis?' + new URLSearchParams({ start: later(-3600000), end: later(60000), timezone: 'UTC' }));
    assert.equal(report.metrics.find(metric => metric.key === 'change.success').records.find(change => change.id === draft.id).outcome, 'failed');
    assert.equal(report.metrics.find(metric => metric.key === 'change.caused-incidents').numerator, 1);
  } finally {
    await context.close();
  }
  console.log('PASS CHANGE-010 browser: watching checks, red and short-window refusals, signed Uptime evidence, linked Oncall incident and verified rollback');
}


async function captureDevelopment(page,path) {
 const previous=page.viewportSize();
 try {
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:width===1440?1000:844});
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   await page.evaluate(()=>window.scrollTo(0,0));
   await page.screenshot({path:width===1440?path:path.replace('.png','-390px.png'),fullPage:true});
  }
 } finally {await page.setViewportSize(previous);}
}

/** GitHub fixture acceptance uses the native signed ingress and existing ticket and change screens. */
export async function developmentJourney({page,base,out}) {
 const api=apiFor(page),at=new Date().toISOString(),signingSecret='synthetic-linen-42101';
 const work=await api('/work',{title:'SSO engineering investigation',body:'A normal sign-in incident needs engineering review.',kind:'incident',deduplicationKey:'synthetic-linen-42102'});
 const repositoryName=['synthetic-linen','issues'].join('/');
 const binding=await api('/development-bindings',{kind:'issue',targetId:work.id,repositoryId:42101,repositoryName,issueNumber:42,signingSecret,consent:true});
 const send=async(id,event,type,delivery)=>{
  const raw=JSON.stringify(event),response=await fetch(base+'/api/v1/webhooks/development/'+id,{method:'POST',headers:{'x-hub-signature-256':'sha256='+createHmac('sha256',signingSecret).update(raw).digest('hex'),'x-github-event':type,'x-github-delivery':delivery},body:raw});
  const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));return body;
 };
 const repository={id:42101,full_name:repositoryName};
 await send(binding.id,{repository,action:'closed',issue:{number:42,state:'closed',updated_at:at}},'issues','synthetic-linen-42103');
 await page.goto(base+'/app#/work/'+work.id);
 await page.getByText('Verify with employee',{exact:true}).waitFor();
 await page.getByText('GitHub issue #42 closed. Verify with employee; this is not verified recovery.',{exact:true}).waitFor();
 await captureDevelopment(page,out+'/INC-004-private-closure.png');
 const service=await api('/services',{name:'SSO development context',description:'New sign-ins',businessImpact:'Employees',source:'Reviewed service register',observedAt:at});
 let template=await api('/change-templates',{title:'Production SSO deployment',risk:'Bounded',impact:'Employees',services:[service.id],cohorts:['employees'],canaryCohorts:['employees'],implementation:{target:'sso',payload:{release:'reviewed'}},compensation:{target:'sso',payload:{release:'prior'}},implementationPlan:'Record production deployment',testPlan:'Check sign-in independently',backoutPlan:'Separate execution grant required',active:true});
 template=await api('/change-templates/'+template.id+'/approve',{revision:template.revision,version:template.data.version,reason:'Approve exact standard plan'});
 const deploy=await api('/development-bindings',{kind:'deployment',targetId:template.id,templateVersion:template.data.version,repositoryId:42101,repositoryName,signingSecret,consent:true});
 const event={repository,deployment:{id:42104,environment:'production',production_environment:true,created_at:at,payload:{pullRequestNumber:42,runId:42105}}};
 const created=await send(deploy.id,event,'deployment','synthetic-linen-42106');
 await page.goto(base+'/app#/changes/'+created.resultId);
 const context=page.getByRole('region',{name:'Development context',exact:true});
 await context.getByRole('link',{name:'GitHub pull request',exact:true}).waitFor();
 assert.equal(await context.getByRole('link',{name:'GitHub Actions run',exact:true}).getAttribute('href'),'https://github.com/'+repositoryName+'/actions/runs/42105');
 assert.equal((await api('/changes/'+created.resultId)).data.changeType,'standard');
 await captureDevelopment(page,out+'/CHANGE-008-production-context.png');
 console.log('PASS developmentJourney: private issue closure and production change context at 1440; screen proof at 1440 and 390');
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
 const base=process.env.LINEN_TEST_URL,out=process.env.LINEN_TEST_OUTPUT;
 if(!base||!out)throw Error('Use the connected browser runner');
 await fs.mkdir(out,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});
 try {
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'UTC'}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(base+'/app');await page.getByLabel('Your name').fill('Morgan Hayes');await page.getByLabel('Workspace name').fill('Development proof');
  await page.getByLabel('Work email').fill('development-owner@example.test');await page.getByLabel('Password',{exact:true}).fill('synthetic-linen-42107');
  await page.getByRole('button',{name:'Create workspace'}).click();await page.getByRole('heading',{name:'Requests',exact:true}).waitFor();
  await finishFirstRun(page,base);await developmentJourney({page,base,out});assert.deepEqual(errors,[]);
 } finally {await browser.close();}
}
