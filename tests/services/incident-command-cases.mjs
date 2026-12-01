import assert from 'node:assert/strict';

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
