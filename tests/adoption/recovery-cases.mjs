import assert from 'node:assert/strict';

export async function recoveryArchiveChecks(ok, request, auth, owner) {
  async function tenant() {
    const { email } = await ok('/fixtures/tenant', 'POST', {}, owner);
    return auth(await request('/login', 'POST', { email, password: 'destination secure password' }));
  }
  async function snapshot(principal, key) {
    const run = await ok('/exports', 'POST', { idempotencyKey: key }, principal, 201);
    for (let n = 0; n < 30; n++) {
      const manifest = await ok(`/exports/${run.id}/advance`, 'POST', {}, principal);
      if (manifest.state !== 'ready') continue;
      const chunks = new Map(), records = [];
      for (const chunk of manifest.chunks) {
        const response = await request(`/exports/${run.id}/chunks/${chunk.ordinal}`, 'GET', undefined, principal);
        assert.equal(response.status, 200);
        const bytes = Buffer.from(await response.arrayBuffer());
        chunks.set(chunk.ordinal, bytes);
        if (chunk.kind === 'records') records.push(...JSON.parse(bytes.toString()));
      }
      return { manifest, chunks, records };
    }
    assert.fail('Recovery snapshot did not finish');
  }

  const source = await tenant(), target = await tenant();
  const email = 'portable-recovery@test.invalid', password = 'portable recovery password';
  const employee = await ok('/members', 'POST', { email, password, name: 'Recovery employee', roles: ['employee'] }, source, 201);
  const employeeAuth = await auth(await request('/login', 'POST', { email, password }));
  const ticket = await ok('/work', 'POST', { title: 'Archived printer fix', body: 'The printer jams.', kind: 'incident',
    beneficiaryId: employee.id, deduplicationKey: 'archived-printer' }, source, 201);
  const path = `/work/${ticket.id}`;
  const pending = await ok(`${path}/recovery`, 'POST', { action: 'ask', revision: ticket.revision,
    resolutionCode: 'Solved (permanent fix)' }, source);
  assert.equal((await request(path, 'GET', undefined, target)).status, 404);
  assert.equal((await request(`${path}/recovery`, 'POST', { action: 'works', revision: pending.revision }, target)).status, 404);
  const confirmed = await ok(`${path}/recovery`, 'POST', { action: 'works', revision: pending.revision }, employeeAuth);
  const expected = { state: 'employee_confirmed', employeeId: employee.id, at: confirmed.closed_at, resolutionCode: 'Solved (permanent fix)' };

  const { manifest, chunks, records } = await snapshot(source, 'with-recovery');
  const record = records.find(row => row.table === 'work_records' && row.key === ticket.id);
  assert.deepEqual(JSON.parse(record.row.recovery_json), expected);
  const run = await ok('/imports', 'POST', { manifest, idempotencyKey: 'restore-recovery' }, target, 201);
  for (const [ordinal, bytes] of chunks) await ok(`/imports/${run.id}/chunks/${ordinal}`, 'PUT', bytes, target, 200, true);
  const report = await ok(`/imports/${run.id}/dry-run`, 'POST', {}, target);
  assert.equal(report.unknownMappings, 0);
  assert.equal(report.unresolvedReferences, 0);
  let result;
  for (let n = 0; n < 30; n++) {
    result = await ok(`/imports/${run.id}/resume`, 'POST', { acceptSemanticLoss: true }, target);
    if (result.state !== 'applying') break;
  }
  assert.equal(result.state, 'restored');
  const { conversations: [restored] } = await ok('/fixtures/records', 'GET', undefined, target);
  assert.notEqual(restored.work.beneficiary_id, employee.id);
  assert.deepEqual(JSON.parse(restored.work.recovery_json), { ...expected, employeeId: restored.work.beneficiary_id });
  assert.equal(restored.recovery.state, 'employee_confirmed');
  assert.equal(restored.recovery.canReport, false);
  assert.ok(restored.messages.some(message => message.author_id === restored.work.beneficiary_id && message.body === 'Employee confirmed recovery.'));

  await ok('/adoption/erase', 'POST', { identity: email }, source);
  await ok('/fixtures/sweep', 'POST', {}, source);
  assert.equal((await ok(path, 'GET', undefined, source)).work.recovery_json, null);
  const after = await snapshot(source, 'after-recovery-erasure');
  assert.equal(after.records.find(row => row.table === 'work_records' && row.key === ticket.id).row.recovery_json, null);
  assert.equal(after.records.some(row => JSON.stringify(row).includes(employee.id)), false);
  console.log('PASS native archive preserves recovery evidence and remaps its employee; tenant boundaries and erasure hold.');
}
