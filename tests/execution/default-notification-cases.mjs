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
  const reply = { body: 'Requester reply text stays in the ticket.', visibility: 'public', sourceMessageId: 'reply-once' };
  await ok(path + '/messages', reply, 'actor', 201);
  await ok(path + '/messages', reply, 'actor', 201);
  await ok(path + '/messages', { ...reply, visibility: 'private', sourceMessageId: 'private-note' }, 'issuer', 201);
  const waiting = await transition(assigned.revision, 'pause', { waitingOn: 'requester' });
  await transition(waiting.revision, 'close');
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

  const currentDepartment = (await ok('/departments/admin')).items.find(item => item.id === department.id);
  await ok(`/departments/${department.id}/members`, { revision: currentDepartment.revision, userId: 'other', active: false });
  assert.deepEqual(await inbox('other'), [], 'Withdrawal of ticket readership hides previously issued notices');
  assert.equal((await call(path, undefined, 'other', workspace)).status, 404);
  assert.equal((await inbox('actor')).length, 3);
}
