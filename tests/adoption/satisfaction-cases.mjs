import assert from 'node:assert/strict';

export async function satisfactionArchiveChecks({ ok, request, auth, owner, database }) {
  const newTenant = async () => {
    const { email } = await ok('/fixtures/tenant', 'POST', {}, owner);
    return auth(await request('/login', 'POST', { email, password: 'destination secure password' }));
  };
  const source = await newTenant();
  const destination = await newTenant();
  const { principal } = await ok('/session', 'GET', undefined, source);
  const email = 'satisfaction-archive-requester@example.test';
  const password = 'synthetic survey archive password';
  const member = await ok('/members', 'POST', { email, password, name: 'Survey requester', roles: ['employee'] }, source, 201);
  const agent = await ok('/members', 'POST', {
    email: 'satisfaction-archive-agent@example.test', password, name: 'Survey agent', roles: ['operator'],
  }, source, 201);
  const requester = await auth(await request('/login', 'POST', { email, password }));
  const group = await ok('/work-groups', 'POST', { name: 'Archive survey team' }, source, 201);
  await ok(`/work-groups/${group.id}/members`, 'POST', { userId: agent.id }, source);
  const work = await ok('/work', 'POST', {
    title: 'Repair my display', body: 'The display went blank', deduplicationKey: 'survey-archive-request',
  }, requester, 201);
  const path = '/work/' + work.id;
  const grouped = await ok(path + '/group', 'POST', { revision: work.revision, groupId: group.id, assigneeId: agent.id }, source);
  await ok(path + '/commands', 'POST', { revision: grouped.revision, command: 'close', reason: 'The display works again' }, source);
  const comment = 'Survey agent fixed the display the same day.';
  await ok(path + '/satisfaction', 'POST', { rating: 'satisfied', comment }, requester, 201);

  const emptyReport = { byGroup: [], byAgent: [], recentComments: [] };
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, destination), emptyReport);
  assert.equal((await request(path, 'GET', undefined, destination)).status, 404);
  assert.equal((await request(path + '/satisfaction', 'POST', { rating: 'dissatisfied' }, destination)).status, 404);
  const report = await ok('/reports/satisfaction', 'GET', undefined, source);
  assert.deepEqual(report.recentComments, [{ rating: 'satisfied', comment }]);
  assert.deepEqual(report.byAgent.map(row => row.responses), [1]);
  const db = await database();
  assert.deepEqual(await db.prepare(`SELECT actor_id,detail_json FROM audit_events
    WHERE workspace_id=? AND action='report.satisfaction_read'`).bind(principal.workspaceId).first(),
  { actor_id: principal.userId, detail_json: '{}' });

  const started = await ok('/exports', 'POST', { idempotencyKey: 'survey-archive-export' }, source, 201);
  let manifest;
  for (let attempt = 0; attempt < 30 && !manifest; attempt++) {
    const result = await ok(`/exports/${started.id}/advance`, 'POST', {}, source);
    if (result.state === 'ready') manifest = result;
  }
  assert.equal(manifest?.tables.work_satisfaction_surveys, 1);
  const transfer = await ok('/imports', 'POST', { manifest, idempotencyKey: 'survey-archive-import' }, destination, 201);
  let exported;
  for (const chunk of manifest.chunks) {
    const response = await request(`/exports/${started.id}/chunks/${chunk.ordinal}`, 'GET', undefined, source);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (chunk.kind === 'records')
      exported ??= JSON.parse(bytes).find(record => record.table === 'work_satisfaction_surveys')?.row;
    await ok(`/imports/${transfer.id}/chunks/${chunk.ordinal}`, 'PUT', bytes, destination, 200, true);
  }
  const invitation = await db.prepare('SELECT * FROM work_satisfaction_surveys WHERE workspace_id=? AND work_id=?')
    .bind(principal.workspaceId, work.id).first();
  assert.deepEqual(exported, invitation, 'The export carries every field of the submitted invitation');
  const dryRun = await ok(`/imports/${transfer.id}/dry-run`, 'POST', {}, destination);
  assert.equal(dryRun.historyOnlyByTable.work_satisfaction_surveys, 1);
  assert.equal(dryRun.unresolvedReferences, 0);
  const refused = await request(`/imports/${transfer.id}/apply`, 'POST', {}, destination);
  assert.equal(refused.status, 409);
  let imported;
  for (let attempt = 0; attempt < 30; attempt++) {
    imported = await ok(`/imports/${transfer.id}/resume`, 'POST', { acceptSemanticLoss: true }, destination);
    if (imported.state !== 'applying') break;
  }
  assert.equal(imported.state, 'restored', JSON.stringify(imported));
  assert.ok(imported.target.some(row => row.table_name === 'work_satisfaction_surveys' && row.state === 'history_only' && row.count === 1));
  const history = await ok(`/imports/${transfer.id}/records`, 'GET', undefined, destination);
  assert.deepEqual(JSON.parse(history.data.find(row => row.table_name === 'work_satisfaction_surveys').row_json), exported);
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, destination), emptyReport);

  assert.equal((await ok('/adoption/erase', 'POST', { identity: agent.id }, source)).state, 'completed');
  const afterAgentErasure = await ok('/reports/satisfaction', 'GET', undefined, source);
  assert.deepEqual(afterAgentErasure.recentComments, []);
  assert.deepEqual(afterAgentErasure.byAgent.map(({ id, invitations, responses }) => ({ id, invitations, responses })),
    [{ id: null, invitations: 1, responses: 1 }]);
  assert.equal((await ok('/adoption/erase', 'POST', { identity: member.id }, source)).state, 'completed');
  assert.deepEqual(await ok('/reports/satisfaction', 'GET', undefined, source), emptyReport);
  assert.equal(await db.prepare('SELECT 1 FROM work_satisfaction_surveys WHERE workspace_id=? AND work_id=?')
    .bind(principal.workspaceId, work.id).first(), null, 'Erasure removes the response from storage');
  assert.equal((await request(`/exports/${started.id}/chunks/${manifest.chunks[0].ordinal}`, 'GET', undefined, source)).status, 409);
  console.log('PASS DESK-009 tenant isolation, audited reporting, survey transfer receipts and erasure');
}
