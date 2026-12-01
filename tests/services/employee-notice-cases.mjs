import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

/** CHANNEL-008 public-route assertions: approved cohorts, live scope, lifecycle and honest email outcomes. */
export async function employeeNoticeChecks(request, db) {
  const as = user => ({ 'x-user': user, 'x-roles': JSON.stringify([user === 'owner' ? 'owner' : user === 'operator' ? 'operator' : 'employee']) });
  const check = (r, status = 200) => { assert.equal(r.status, status, 'CHANNEL-008 ' + JSON.stringify(r)); return r.json; };
  const api = async (method, path, body, user = 'owner', status = 200) => check(await request(method, path, body, as(user)), status);
  for (const [user,name] of [['employee','Sales teammate'],['outsider','Engineering teammate'],['owner','Owner'],['operator','Operator']]) {
    await db.prepare('INSERT INTO users(id,email,name,password_hash,created_at) VALUES(?,?,?,\'synthetic-linen-14006\',datetime(\'now\')) ON CONFLICT(id) DO UPDATE SET name=excluded.name').bind(user, user+'@example.test', name).run();
  }
  await db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind('w1','outsider','["employee"]').run();
  await db.prepare('INSERT INTO work_requester_groups(id,workspace_id,name,members_json,created_at) VALUES(?,?,?,?,?)').bind('sales','w1','Sales','["employee"]',new Date().toISOString()).run();
  const service = await api('POST','/services',{name:'Sales Console',description:'Order entry',businessImpact:'Sales interrupted',source:'owner',observedAt:new Date().toISOString(),visibility:'workspace'},'owner',201);
  let incident = await api('POST','/incidents',{title:'Order entry unavailable',serviceId:service.id,impact:'Sales cannot enter orders',cohorts:['sales'],visibility:'workspace'},'owner',201);
  const base = `/incidents/${incident.id}/notices`;
  const read = () => api('GET',base);
  const publish = async (body = {}, user = 'owner', status = 201) => api('POST',base,{revision:(await read()).revision,groupId:'sales',message:'Sales Console new sessions are failing. We are investigating.',cadenceMinutes:30,...body},user,status);
  await publish({},'employee',403);
  await publish({cadenceMinutes:0},'owner',422);
  await publish({cadenceMinutes:1.5},'owner',422);
  await publish({groupId:'missing'},'owner',404);
  await api('POST',`/incidents/${incident.id}/notices`,{revision:0,groupId:'sales'},'owner',409);
  const mailSecret = (await api('POST','/fixture/secret',{apiKey:'test-only-notice-key'})).secret;
  await db.prepare('INSERT INTO connections(id,workspace_id,provider,status,config_json,secret_ciphertext,name,created_at,updated_at) VALUES(?,?,?,?,?,?,\'synthetic-linen-14007\',datetime(\'now\'),datetime(\'now\'))')
    .bind('notice-mail','w1','sendgrid','active',JSON.stringify({from:'linen@example.test'}),mailSecret).run();
  let published = await publish({emailConnectionId:'notice-mail'}), n=published.items[0];
  assert.equal(n.state,'open');assert.equal(n.publishedBy,'owner');assert.ok(n.nextUpdateAt>n.publishedAt);
  assert.equal((await api('GET','/service-notices',undefined,'employee')).items[0].message,n.message);
  assert.equal((await api('GET','/service-notices',undefined,'outsider')).items.length,0,'CHANNEL-008 outside cohort sees no notice or count');
  assert.equal((await api('GET','/service-notices',undefined,'owner')).items.length,0,'CHANNEL-008 owner not in cohort has no employee banner');
  const employeeSource=await api('GET','/incidents/'+incident.id,undefined,'outsider');
  assert.equal(employeeSource.data.employeeNotices,undefined,'CHANNEL-008 generic source read cannot leak cohort notices');
  const sameWorkspace=await request('GET','/service-notices',undefined,{'x-user':'employee','x-workspace':'w2','x-roles':'["employee"]'});check(sameWorkspace,404);
  assert.equal((await api('POST','/service-notices/suggestions',{question:'My SALES CONSOLE is broken'},'employee')).items[0].id,n.id);
  assert.equal((await api('POST','/service-notices/suggestions',{question:'The laptop fan is loud'},'employee')).items.length,0);
  assert.equal((await api('POST','/service-notices/suggestions',{question:'Sales Console2 fails'},'employee')).items.length,0,'CHANNEL-008 whole service phrase, not a substring');
  assert.equal((await api('POST','/service-notices/suggestions',{question:'Sales Console fails'},'outsider')).items.length,0);
  await api('POST','/service-notices/suggestions',{question:'x'.repeat(50001)},'employee',422);
  await api('POST',`${base}/${n.id}/all-clear`,{revision:published.revision,message:'All-clear',verification:'Unsupported claim'},'owner',422);
  await api('POST','/services/process-due',{});
  let calls=(await api('GET','/fixture/notice-mail')).calls;
  assert.equal(calls.length,1);assert.equal(calls[0].personalizations[0].to[0].email,'employee@example.test');
  const bytes=JSON.stringify(calls[0]);assert.ok(bytes.includes('https://linen.example.test/app#/work?notice='));
  assert.ok(!bytes.includes('Sales Console')&&!bytes.includes('investigating'),'CHANNEL-008 email contains no incident/cohort message');
  let jobs=(await api('GET','/service-notifications')).items.filter(j=>j.kind==='employee-notice');
  assert.equal(jobs[0].state,'accepted','CHANNEL-008 202 is acceptance, never delivery');
  await api('POST',`/service-notifications/${jobs[0].id}/reconcile`,{},'owner',409);
  await api('POST','/services/process-due',{});assert.equal((await api('GET','/fixture/notice-mail')).calls.length,1,'CHANNEL-008 no duplicate send');
  // A due cadence produces only one generic reminder, retaining the last human progress time.
  let row=await api('GET','/incidents/'+incident.id);const humanUpdate=n.updatedAt;
  const raw=await db.prepare('SELECT data_json FROM svc_records WHERE id=?').bind(incident.id).first();
  let data=JSON.parse(raw.data_json);data.employeeNotices[0].nextUpdateAt='2020-01-01T00:00:00.000Z';
  await db.prepare('UPDATE svc_records SET data_json=? WHERE id=?').bind(JSON.stringify(data),incident.id).run();
  await api('POST','/services/process-due',{});await api('POST','/services/process-due',{});
  assert.equal((await api('GET','/fixture/notice-mail')).calls.length,2,'CHANNEL-008 one cadence reminder');
  n=(await read()).items[0];assert.equal(n.updatedAt,humanUpdate,'CHANNEL-008 cadence never pretends a human updated progress');
  // Current group membership and source access gate both reads and pending sends.
  const update=async(message,user='owner')=>api('POST',`${base}/${n.id}/update`,{revision:(await read()).revision,message},user);
  await update('New scoped progress');
  await db.prepare("UPDATE work_requester_groups SET members_json='[]' WHERE id='sales'").run();
  assert.equal((await api('GET','/service-notices',undefined,'employee')).items.length,0);
  await api('POST','/services/process-due',{});assert.equal((await api('GET','/fixture/notice-mail')).calls.length,2);
  await db.prepare("UPDATE work_requester_groups SET members_json='[\"employee\"]' WHERE id='sales'").run();
  await update('Still investigating');
  await db.prepare("UPDATE svc_records SET visibility='operators' WHERE id=?").bind(service.id).run();
  assert.equal((await api('GET','/service-notices',undefined,'employee')).items.length,0);
  await api('POST','/services/process-due',{});assert.equal((await api('GET','/fixture/notice-mail')).calls.length,2);
  await publish({},'owner',403,'CHANNEL-008 a publisher cannot send a source outside cohort scope');
  await db.prepare("UPDATE svc_records SET visibility='workspace' WHERE id=?").bind(service.id).run();
  await update('Before member deactivation');
  await db.prepare("UPDATE memberships SET active=0 WHERE user_id='employee' AND workspace_id='w1'").run();
  await api('GET','/service-notices',undefined,'employee',404);
  await api('POST','/services/process-due',{});assert.equal((await api('GET','/fixture/notice-mail')).calls.length,2);
  await db.prepare("UPDATE memberships SET active=1 WHERE user_id='employee' AND workspace_id='w1'").run();
  // Revoking the original publisher also fences queued sends even when another operator runs the scheduler.
  await update('Before publisher revocation','operator');
  assert.equal((await read()).items[0].publishedBy,'operator','CHANNEL-008 an explicit republish records the current publisher for future cadence');
  await db.prepare("UPDATE memberships SET roles_json='[\"employee\"]' WHERE user_id='operator' AND workspace_id='w1'").run();
  await api('POST','/services/process-due',{});assert.equal((await api('GET','/fixture/notice-mail')).calls.length,2);
  await db.prepare("UPDATE memberships SET roles_json='[\"operator\"]' WHERE user_id='operator' AND workspace_id='w1'").run();
  // New versions supersede old pending mail, and ambiguous provider responses never retry.
  await update('Superseded version');await update('Current version');
  await api('POST','/fixture/notice-mail',{status:503});
  await api('POST','/services/process-due',{});await api('POST','/services/process-due',{});
  assert.equal((await api('GET','/fixture/notice-mail')).calls.length,1,'CHANNEL-008 uncertain write is never retried');
  assert.ok((await api('GET','/service-notifications')).items.some(j=>j.kind==='employee-notice'&&j.state==='unknown'));
  await api('POST','/fixture/notice-mail',{status:202});
  // Independent recovery admission is still the existing incident public door.
  incident=await api('GET','/incidents/'+incident.id);
  const t=Date.now(),proof={evidenceId:'independent-notice',incidentId:incident.id,serviceId:service.id,cohort:'sales',observedAt:new Date(t).toISOString(),expiresAt:new Date(t+60000).toISOString(),verifierVersion:'1',independent:true,usable:true,negativeChecksPassed:true,executionId:'notice-proof',source:'probe'};
  incident=await api('POST',`/incidents/${incident.id}/recovery`,{revision:incident.revision,evidence:[proof]});assert.equal(incident.data.status,'restored');
  // A stale stored restored status cannot manufacture a new recovery attestation.
  await db.prepare("UPDATE svc_records SET data_json=json_set(data_json,'$.recoveries[0].expiresAt','2020-01-01T00:00:00Z') WHERE id=?").bind(incident.id).run();
  await api('POST',`${base}/${n.id}/all-clear`,{revision:(await read()).revision,message:'Stale recovery',verification:'Expired observation'},'operator',422);
  await db.prepare("UPDATE svc_records SET data_json=json_set(data_json,'$.recoveries[0].expiresAt',?) WHERE id=?").bind(proof.expiresAt,incident.id).run();
  published=await api('POST',`${base}/${n.id}/all-clear`,{revision:(await read()).revision,message:'Sales Console new sessions independently verified.',verification:'Recovery probe notice-proof'},'operator');
  n=published.items[0];assert.equal(n.verifiedBy,'operator');assert.equal(n.state,'all-clear');assert.equal(n.nextUpdateAt,null);
  const shown=(await api('GET','/service-notices',undefined,'employee')).items[0];assert.equal(shown.verifiedBy,'Operator');assert.equal(shown.state,'all-clear');
  assert.equal((await api('POST','/service-notices/suggestions',{question:'Sales Console still fails'},'employee')).items.length,0,'CHANNEL-008 an all-clear is no open-incident suggestion');
  await api('POST',`${base}/${n.id}/withdraw`,{revision:published.revision},'owner',403);
  await db.prepare("UPDATE svc_records SET data_json=json_set(data_json,'$.recoveries[0].expiresAt','2020-01-01T00:00:00Z') WHERE id=?").bind(incident.id).run();
  assert.equal((await api('GET','/service-notices',undefined,'employee')).items[0].state,'all-clear','CHANNEL-008 recorded all-clear retained until named verifier withdraws');
  await api('POST',`${base}/${n.id}/update`,{revision:published.revision,message:'Replace retained recovery'},'operator',409);
  // Provider outage and a removed cohort cannot prevent the named verifier from withdrawing portal guidance.
  await db.prepare("UPDATE connections SET status='disconnected' WHERE id='notice-mail'").run();
  await db.prepare("DELETE FROM work_requester_groups WHERE id='sales'").run();
  await api('POST',`${base}/${n.id}/withdraw`,{revision:published.revision},'operator');
  await db.prepare('INSERT INTO work_requester_groups(id,workspace_id,name,members_json,created_at) VALUES(?,?,?,?,?)').bind('sales','w1','Sales','["employee"]',new Date().toISOString()).run();
  assert.equal((await api('GET','/service-notices',undefined,'employee')).items.length,0);
  // Concurrent publication through the same source revision has one winner and no losing mail intent.
  const revision=(await read()).revision, body={revision,groupId:'sales',message:'Another interruption',cadenceMinutes:30};
  const race=await Promise.all([request('POST',base,body),request('POST',base,body)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  console.log('PASS CHANNEL-008: public-route cohort-only notices, exact service suggestions, source/member/publisher rechecks, cadence, email acceptance/unknown/no repeat, named verified all-clear, retained recovery, withdrawal and concurrent CAS. Slack/Teams remain unimplemented.');
}

export async function monitoringCorrelationChecks({ request, ok, db }) {
  const at = Date.now() - 4000, failureMode = 'New sign-ins fail';
  const serviceInput = { name: 'Grouped SSO alerts', description: 'New sign-ins', businessImpact: 'Employees cannot sign in', source: 'owner', observedAt: new Date(at).toISOString() };
  const service = await ok('POST', '/services', serviceInput);
  const monitorInput = { serviceId: service.id, connectionId: 'monitor-connection', freshnessMs: 60000, priority: 'P1', cohorts: ['employee'] };
  const uptime = await ok('POST', '/monitors', { ...monitorInput, name: 'HTTPS check', source: 'uptime', externalMonitorId: 'uptime-sso', failureMode });
  const pagerduty = await ok('POST', '/monitors', { ...monitorInput, name: 'Synthetic sign-in', source: 'pagerduty', externalMonitorId: 'pagerduty-sso', cohorts: ['remote'] });
  const unrelated = await ok('POST', '/monitors', { ...monitorInput, name: 'Password reset check' });
  const operator = { 'x-user': 'operator', 'x-roles': '["operator"]' };
  const secondCompany = { 'x-workspace': 'w2' };
  const binding = { revision: pagerduty.revision, failureMode };
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding, operator)).status, 403);
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding, secondCompany)).status, 404);
  assert.equal((await request('POST', '/monitors', { ...monitorInput, name: 'Operator grouping', failureMode }, operator)).status, 403);
  const configured = await ok('PATCH', `/monitors/${pagerduty.id}`, binding);
  assert.equal(configured.data.failureMode, failureMode);
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding)).status, 409);
  await ok('POST', '/oncall-rotations', { serviceId: service.id, startsAt: new Date(at - 60000).toISOString(), endsAt: new Date(at + 3600000).toISOString(), recipientIds: ['owner'] });

  async function send(monitor, id, offset, healthy = false) {
    const atMs = at + offset, timestamp = String(Math.floor(Date.now() / 1000));
    const { source, externalMonitorId, serviceId } = monitor.data;
    const body = source === 'uptime' ? { schemaVersion: 2, monitorId: externalMonitorId, id, kind: healthy ? 'recovery' : 'trigger', observedAt: atMs }
      : source === 'pagerduty' ? { event: { id, event_type: healthy ? 'incident.resolved' : 'incident.triggered', occurred_at: new Date(atMs).toISOString(), data: { id: 'pagerduty-alert', service: { id: externalMonitorId } } } }
        : { id, serviceId, status: healthy ? 'healthy' : 'failed', observedAt: new Date(atMs).toISOString(), failureMode };
    const sign = (text, encoding) => createHmac('sha256', 'fixture-signing-secret').update(text).digest(encoding);
    const raw = JSON.stringify(body);
    const headers = source === 'uptime' ? { 'x-lamp-timestamp': timestamp, 'x-lamp-signature': sign(timestamp + '.' + raw, 'base64url') }
      : source === 'pagerduty' ? { 'x-pagerduty-signature': 'v1=' + sign(raw, 'hex') }
        : { 'x-linen-timestamp': timestamp, 'x-linen-signature': sign(timestamp + '.' + raw, 'hex') };
    return ok('POST', '/webhooks/monitoring/' + monitor.id, body, headers);
  }
  const incidents = async () => (await ok('GET', '/incidents')).items.filter(i => i.data.serviceId === service.id);
  const notifications = async id => (await ok('GET', '/service-notifications')).items.filter(n => n.record_id === id).map(n => n.kind);
  const tick = () => ok('POST', '/services/process-due', {});
  await send(uptime, 'first-trigger', 1);
  await send(pagerduty, 'first-trigger', 2);
  assert.equal((await send(pagerduty, 'first-trigger', 2)).duplicate, true);
  await send(unrelated, 'reset-trigger', 3);
  await Promise.all([tick(), tick()]);
  assert.deepEqual((await tick()).failures, []);
  const opened = await incidents();
  assert.equal(opened.length, 2, 'Related alerts share one incident, and payload labels cannot group unrelated alerts');
  const shared = opened.find(i => i.data.monitorFailureMode === failureMode);
  assert.deepEqual(shared.data.monitorEvents.map(e => [e.monitorId, e.id]), [[uptime.id, 'first-trigger'], [pagerduty.id, 'first-trigger']]);
  assert.deepEqual(shared.data.cohorts, ['employee', 'remote']);
  assert.equal(opened.find(i => i.id !== shared.id).data.monitorId, unrelated.id);
  assert.deepEqual(await notifications(shared.id), ['oncall-page'], 'The shared incident queues one page for the rotation recipient');
  const linked = await ok('POST', `/incidents/${shared.id}/link`, { revision: shared.revision, employeeIncidentId: 'work-1' });
  const currentUptime = await ok('GET', `/monitors/${uptime.id}`);
  await ok('PATCH', `/monitors/${uptime.id}`, { revision: currentUptime.revision, failureMode: 'Different failure' });
  await send(uptime, 'first-recovery', 4, true);
  await tick();
  const partial = await ok('GET', `/incidents/${linked.id}`);
  assert.deepEqual(partial.data.monitorEvents.map(e => [e.monitorId, e.status]), [[uptime.id, 'failed'], [pagerduty.id, 'failed'], [uptime.id, 'healthy']]);
  assert.equal(partial.data.monitorRecovery, undefined, 'The other source is still failing');
  assert.equal(partial.data.status, 'investigating');
  assert.deepEqual(partial.data.recoveries, []);
  assert.equal(partial.data.links[0].recovery, 'unverified');
  assert.equal((await db.prepare("SELECT state FROM work_records WHERE id='work-1'").first()).state, 'open');

  await send(pagerduty, 'second-recovery', 5, true);
  await tick();
  const recovered = await ok('GET', `/incidents/${shared.id}`);
  assert.equal(recovered.data.monitorRecovery.id, 'second-recovery');
  assert.equal(recovered.data.status, 'investigating');
  const regroup = await ok('GET', `/monitors/${uptime.id}`);
  await ok('PATCH', `/monitors/${uptime.id}`, { revision: regroup.revision, failureMode });
  await send(uptime, 'next-trigger', 6);
  await send(pagerduty, 'next-trigger', 7);
  await send(uptime, 'next-recovery', 8, true);
  await tick();
  const next = (await incidents()).filter(i => i.data.monitorFailureMode === failureMode && i.id !== shared.id);
  assert.equal(next.length, 1, 'The next overlap creates one new incident even when a recovery arrives before the tick');
  assert.deepEqual(next[0].data.monitorEvents.map(e => e.status), ['failed', 'failed', 'healthy']);
  assert.deepEqual(await notifications(shared.id), ['oncall-page']);
  assert.deepEqual(await notifications(next[0].id), ['oncall-page']);
  assert.equal((await request('GET', `/incidents/${shared.id}`, undefined, secondCompany)).status, 404);
  console.log('PASS INC-002: owner grouping, signed cross-source timeline, separate unrelated alert, one rotation page per outage and independent employee recovery');
}

export async function incidentCommandChecks(request, db, service) {
  const responder = 'incident-responder';
  const outsiders = ['incident-unscoped', 'incident-inactive', 'incident-other-company'];
  for (const userId of [responder, ...outsiders]) {
    await db.prepare('INSERT INTO users(id,email,name,password_hash,created_at) VALUES(?,?,?,?,?)')
      .bind(userId, userId+'@example.test', userId, 'synthetic-linen-incident', new Date().toISOString()).run();
    await db.prepare('INSERT INTO memberships VALUES(?,?,?,?)')
      .bind(userId === outsiders[2] ? 'w2' : 'w1', userId, '["operator"]', userId === outsiders[1] ? 0 : 1).run();
  }
  const asOperator = userId => ({'x-user':userId,'x-roles':'["operator"]'});
  const operator = asOperator('operator');
  async function call(method, path, body, headers) {
    const result = await request(method, path, body, headers);
    assert.ok(result.status < 300, JSON.stringify(result));
    return result.json;
  }

  const incident = await call('POST', '/incidents', {
    title:'Major Orders interruption', serviceId:service.id, impact:'Orders blocked',
    cohorts:['employee'], priority:'P1', major:true, visibility:'restricted', participants:[responder],
  }, operator);
  const path = '/incidents/'+incident.id;
  const history = async () => (await call('GET', '/service-history/'+incident.id)).items
    .filter(event => event.action === 'incident-command-handed-off');
  const handoff = (commanderId, revision, headers) => request('POST', path+'/command-handoff', {commanderId, revision}, headers);
  const reminders = async () => (await call('GET', '/service-notifications')).items
    .filter(item => item.record_id === incident.id && item.kind === 'update-due');
  const submissions = async () => (await call('GET', '/fixture/incident-reminders')).calls
    .filter(item => item.recordId === incident.id).map(item => item.recipient);
  const sweep = headers => call('POST', '/services/process-due', {}, headers);

  assert.equal(incident.data.commander, 'operator');
  assert.equal((await handoff(responder, incident.revision, asOperator(responder))).status, 403, 'Readable responder cannot take command');
  assert.equal((await handoff(responder, incident.revision, {'x-workspace':'w2'})).status, 404);
  assert.equal((await handoff(outsiders[0], incident.revision)).status, 403, 'Restricted access is required');
  for (const ineligible of ['employee', ...outsiders.slice(1)])
    assert.equal((await handoff(ineligible, incident.revision)).status, 400, 'Active same-company responder is required');
  assert.equal((await handoff(responder, incident.revision, asOperator('employee'))).status, 403, 'Current membership must still grant the operator role');
  assert.deepEqual(await history(), []);
  assert.deepEqual(await call('GET', path), incident);

  const settings = await db.prepare("SELECT settings_json FROM workspace_settings WHERE workspace_id='w1'").first();
  await db.prepare("UPDATE workspace_settings SET settings_json=json_remove(settings_json,'$.notificationConnectionId') WHERE workspace_id='w1'").run();
  await sweep();
  assert.deepEqual((await reminders()).map(job => [job.recipient_id, job.state]), [['operator','pending']]);

  const results = await Promise.all([handoff(responder, incident.revision, operator), handoff(responder, incident.revision, operator)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409], 'Concurrent transfers of the same revision have one winner');
  const transferred = results.find(result => result.status === 200).json;
  assert.equal(transferred.data.commander, responder);
  assert.equal(transferred.ownerId, incident.ownerId);
  assert.deepEqual(transferred.participants, incident.participants);
  assert.equal(transferred.data.nextUpdateAt, incident.data.nextUpdateAt, 'Handoff preserves the update deadline');
  assert.equal((await handoff('owner', incident.revision)).status, 409, 'Stale owner handoff is refused');
  assert.equal((await handoff('owner', transferred.revision, operator)).status, 403, 'Previous commander loses handoff authority');
  const events = await history();
  assert.equal(events.length, 1);
  assert.equal(events[0].actor, 'operator');
  assert.deepEqual(events[0].changes.find(change => change.field === 'commander'), {field:'commander', before:'operator', after:responder});

  const activityBeforeSweep = (await call('GET', '/service-history/'+incident.id)).items;
  await sweep(asOperator(outsiders[0]));
  assert.deepEqual((await reminders()).map(job => [job.recipient_id, job.state]), [['operator','pending']],
    'A sweep by an unscoped operator cannot change a restricted reminder');
  assert.deepEqual((await call('GET', '/service-history/'+incident.id)).items, activityBeforeSweep);

  await db.prepare("UPDATE workspace_settings SET settings_json=? WHERE workspace_id='w1'").bind(settings.settings_json).run();
  await sweep();
  await sweep();
  const deliveries = await reminders();
  assert.deepEqual(deliveries.map(job => [job.recipient_id, job.state, job.attempts]).sort(),
    [[responder,'submitted',1],['operator','superseded',0]]);
  assert.deepEqual(await submissions(), [responder], 'The webhook received one reminder addressed to the new commander');
  const reclaim = await handoff('operator', transferred.revision);
  assert.equal(reclaim.status, 200, 'An owner can hand off command without holding it');
  await sweep();
  assert.equal((await reminders()).filter(job => job.recipient_id === 'operator' && job.state === 'submitted').length, 1,
    'Returning command during the same cadence produces one new reminder');
  assert.deepEqual(await submissions(), [responder, 'operator']);
}
