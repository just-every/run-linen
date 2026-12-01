import assert from 'node:assert/strict';

export async function defaultNotificationChecks({ call, db, time }) {
  const workspace = 'default-notifications';
  await db.batch([
    db.prepare('INSERT INTO workspaces VALUES(?,?,?)').bind(workspace, 'Default notifications', time),
    db.prepare("INSERT INTO workspace_settings VALUES(?,'{}',1)").bind(workspace),
    ...[['issuer', 'owner'], ['actor', 'employee'], ['other', 'operator']].map(([user, role]) =>
      db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind(workspace, user, JSON.stringify([role]))),
  ]);
  const ok = async (path, body, user = 'issuer', status = 200, scope = workspace) => {
    const result = await call(path, body, user, scope);
    assert.equal(result.status, status, `${path} ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const inbox = async (user, scope) => (await ok('/notification-inbox', undefined, user, 200, scope)).items;
  assert.deepEqual((await ok('/notification-config')).rules, []);
  assert.deepEqual(await inbox('actor'), []);
  assert.deepEqual(await inbox('other'), []);

  const department = await ok('/departments', { name: 'Facilities', kind: 'facilities' }, 'issuer', 201);
  await ok(`/departments/${department.id}/members`, { revision: department.revision, userId: 'other', active: true });
  const request = {
    title: 'Replace a damaged lock',
    body: 'Request conversation text stays in the ticket.',
    departmentId: department.id,
    deduplicationKey: 'default-notifications-request',
  };
  const work = await ok('/work', request, 'actor', 201);
  assert.equal((await ok('/work', request, 'actor', 201)).id, work.id);
  const path = `/work/${work.id}`;
  const transition = (revision, command, extra) => ok(path + '/commands', { revision, command, reason: 'Test ticket transition', ...extra });
  const assigned = await transition(work.revision, 'assign', { assigneeId: 'other' });
  const reply = { body: 'Requester reply text stays in the ticket.', visibility: 'public', sourceMessageId: 'r'.repeat(1000) };
  await ok(path + '/messages', reply, 'actor', 201);
  await ok(path + '/messages', reply, 'actor', 201);
  await ok(path + '/messages', { ...reply, visibility: 'private', sourceMessageId: 'private-note' }, 'issuer', 201);
  const waiting = await transition(assigned.revision, 'pause', { waitingOn: 'requester' });
  const closed = await transition(waiting.revision, 'close', { assigneeId: 'issuer' });
  assert.equal(closed.assignee_id, 'other', 'Closing cannot change the assignment');
  await ok(path + '/commands', { revision: waiting.revision, command: 'close', reason: 'Stale retry' }, 'issuer', 409);

  const requesterItems = await inbox('actor');
  const assigneeItems = await inbox('other');
  assert.deepEqual(requesterItems.map(item => item.event).sort(), ['ticket.received', 'ticket.resolved', 'ticket.waiting_on_you']);
  assert.deepEqual(assigneeItems.map(item => item.event).sort(), ['ticket.assigned', 'ticket.requester_reply']);
  assert.ok(requesterItems.find(item => item.event === 'ticket.received').body.includes(work.id));
  for (const [user, items] of [['actor', requesterItems], ['other', assigneeItems]]) {
    for (const item of items) {
      assert.equal(item.state, 'available');
      assert.equal(item.url, '/app#' + path);
      assert.equal((await ok(item.url.split('#')[1], undefined, user)).work.id, work.id);
      assert.ok(!item.body.includes('stays in the ticket'));
    }
  }
  assert.deepEqual(await inbox('issuer'), [], 'Being owner alone does not make someone a recipient');
  assert.ok(!(await inbox('other', 'w')).some(item => item.workId === work.id));
  assert.equal((await call(path, undefined, 'other', 'w')).status, 404);

  const group = await ok('/work-groups', { name: 'Facilities agents', departmentId: department.id }, 'issuer', 201);
  for (const userId of ['issuer', 'other']) await ok(`/work-groups/${group.id}/members`, { userId });
  const groupWork = await ok('/work', { ...request, deduplicationKey: 'group-notice' }, 'actor', 201);
  const place = revision => ok(`/work/${groupWork.id}/group`, { revision, groupId: group.id, assigneeId: 'other' });
  const placed = await place(groupWork.revision);
  await place(placed.revision);
  await ok(`/work/${groupWork.id}/messages`, reply, 'actor', 201);
  const eventsFor = async (user, ticket) => (await inbox(user)).filter(item => item.workId === ticket.id).map(item => item.event).sort();
  assert.deepEqual(await eventsFor('other', groupWork), ['ticket.assigned', 'ticket.requester_reply'],
    'An assignee who is also in the destination group gets exactly one assignment notice');
  assert.deepEqual(await eventsFor('issuer', groupWork), ['ticket.assigned'], 'Other agents in the destination group get the assignment only');
  assert.deepEqual(await eventsFor('actor', groupWork), ['ticket.received']);

  const currentDepartment = (await ok('/departments/admin')).items.find(item => item.id === department.id);
  await ok(`/departments/${department.id}/members`, { revision: currentDepartment.revision, userId: 'other', active: false });
  assert.deepEqual(await inbox('other'), [], 'Withdrawal of ticket readership hides previously issued notices');
  assert.equal((await call(path, undefined, 'other', workspace)).status, 404);
  assert.equal((await eventsFor('actor', work)).length, 3);

  await ok(`/work-groups/${group.id}/assignment`, { mode: 'round_robin' });
  await ok('/work-routing/rules', { name: 'Route Facilities requests', departmentId: department.id, position: 1, groupId: group.id }, 'issuer', 201);
  const routed = await ok('/work', { ...request, deduplicationKey: 'routed-notice' }, 'actor', 201);
  assert.equal(routed.assignee_id, 'issuer');
  assert.deepEqual(await eventsFor('issuer', routed), ['ticket.assigned']);
  assert.deepEqual(await eventsFor('other', routed), [], 'A group entry confers no department access');
  await ok('/notification-preferences', { event: 'ticket.received', channel: 'portal', enabled: false }, 'actor');
  const optedOut = await ok('/work', { ...request, deduplicationKey: 'opted-out-receipt' }, 'actor', 201);
  assert.deepEqual(await eventsFor('actor', optedOut), []);
  assert.deepEqual(await eventsFor('actor', work), ['ticket.resolved', 'ticket.waiting_on_you']);

  await ok('/notification-preferences', { event: 'ticket.received', channel: 'portal', language: 'es-US', enabled: true }, 'actor');
  const localized = await ok('/work', { ...request, deduplicationKey: 'localized-receipt' }, 'actor', 201);
  const receipt = (await inbox('actor')).find(item => item.workId === localized.id && item.event === 'ticket.received');
  assert.equal(receipt.subject, 'Solicitud recibida');
  assert.ok(receipt.body.includes(localized.id));

  await db.prepare('UPDATE workspace_settings SET settings_json=? WHERE workspace_id=?').bind(JSON.stringify({ executionHeld: true }), workspace).run();
  assert.deepEqual(await inbox('actor'), [], 'An execution hold also hides prior portal notices');
  const held = await ok('/work', { ...request, deduplicationKey: 'held-notice' }, 'actor', 201);
  await db.prepare("UPDATE workspace_settings SET settings_json='{}' WHERE workspace_id=?").bind(workspace).run();
  assert.deepEqual(await eventsFor('actor', held), [], 'The hold prevents delivery when the event is committed');

  await db.prepare('UPDATE memberships SET roles_json=? WHERE workspace_id=? AND user_id=?').bind('["hr"]', workspace, 'other').run();
  const hr = await ok('/departments', { name: 'People Operations', kind: 'hr' }, 'issuer', 201);
  await ok(`/departments/${hr.id}/members`, { revision: hr.revision, userId: 'other', active: true });
  const hrWork = await ok('/work', { ...request, departmentId: hr.id, sensitivity: 'hr', deduplicationKey: 'hr-notice' }, 'issuer', 201);
  await ok(`/work/${hrWork.id}/department`, { departmentId: null, assigneeId: 'other', revision: hrWork.revision, reason: 'Move with HR scope retained' });
  assert.deepEqual(await eventsFor('other', hrWork), ['ticket.assigned'], 'A scoped HR assignee receives the handoff notice');
  assert.deepEqual(await eventsFor('actor', hrWork), [], 'The HR handoff stays within its retained audience');
}
