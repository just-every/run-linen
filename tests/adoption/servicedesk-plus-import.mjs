import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importHarness } from './freshservice-import-harness.mjs';

const origin = 'http://localhost';
const base = '/adoption/servicedesk-plus-imports';
const file = await readFile(new URL('./fixtures/servicedesk-plus/requests.csv', import.meta.url), 'utf8');
const input = {
  account: 'northwind-it',
  timezone: 'UTC',
  files: [{ name: 'requests.csv', format: 'tickets-csv', base64: Buffer.from(file).toString('base64') }],
};
const harness = await importHarness();

function request(path, method, body, auth) {
  return harness.fetch(origin + '/api/v1' + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...auth },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function ok(path, method, body, auth, status = 200) {
  const response = await request(path, method, body, auth);
  assert.equal(response.status, status, `${path}: ${await response.clone().text()}`);
  return response.json();
}

async function signIn(path, credentials, status) {
  const response = await request(path, 'POST', credentials);
  assert.equal(response.status, status, await response.clone().text());
  const Cookie = response.headers.get('set-cookie').split(';')[0];
  const session = await ok('/session', 'GET', undefined, { Cookie });
  return { Cookie, 'X-Linen-CSRF': session.csrfToken };
}

async function complete(id, auth) {
  for (let i = 0; i < 13; i++) {
    const result = await ok(`${base}/${id}/resume`, 'POST', {}, auth);
    if (result.state === 'completed') return;
  }
  assert.fail('The import did not complete within its source record count');
}

try {
  await harness.start();
  const owner = await signIn('/setup', {
    email: 'owner@example.test', name: 'Owner', password: 'fixture owner password', workspaceName: 'Northwind',
  }, 201);
  const member = async (name, email, role) => {
    const password = 'fixture member password';
    const { id } = await ok('/members', 'POST', { name, email, password, roles: [role] }, owner, 201);
    return { id, login: () => signIn('/login', { email, password }, 200) };
  };
  const employee = await (await member('María Núñez', 'maria@example.test', 'employee')).login();
  const otherOwner = await member('Other owner', 'other@example.test', 'owner');
  const db = await harness.db();
  const otherWorkspace = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO workspaces VALUES(?,?,?)').bind(otherWorkspace, 'Other company', new Date().toISOString()),
    db.prepare('UPDATE memberships SET workspace_id=? WHERE user_id=?').bind(otherWorkspace, otherOwner.id),
  ]);
  const other = await otherOwner.login();
  const dryRun = base + '/dry-run';
  const count = async table => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n;

  const review = await ok(dryRun, 'POST', { input }, { ...owner, 'X-Test-Read-Only': '1' });
  assert.equal(review.counts.input, 13);
  assert.equal(review.counts.duplicates, 1);
  assert.equal(review.counts.effects, 12);
  assert.equal(review.counts.rejected, 0);
  assert.equal(await count('work_records'), 0);
  assert.equal(await count('ik_jobs'), 0);
  assert.ok(review.diagnostics.some(d => d.code === 'DUPLICATE_SOURCE' && d.sourceId === 'IT-5102' && d.location.row === 14));
  assert.ok(review.records.find(row => row.sourceId === 'IT-5102').omissions.some(o => o.field === 'Last Updated Time'));
  assert.equal((await request(dryRun, 'POST', { input }, employee)).status, 403);

  const changedFile = text => ({
    ...input, files: [{ ...input.files[0], base64: Buffer.from(text).toString('base64') }],
  });
  const alternateHeaders = changedFile(file.replace(/^ID,/, 'Request ID,').replace(',Created Time,', ',Created Date,'));
  const alternateReview = await ok(dryRun, 'POST', { input: alternateHeaders }, owner);
  assert.deepEqual(alternateReview.records.map(r => r.targets), review.records.map(r => r.targets));
  const unusualRequester = changedFile(file.replace('María Núñez,Samir', 'constructor,Samir'));
  assert.equal((await ok(dryRun, 'POST', { input: unusualRequester }, owner)).counts.effects, 12);
  for (const [badFile, message] of [
    [file.replace('Nov 2, 2026 12:05 AM', 'Feb 30, 2026 12:05 AM'), /CSV record 2: Invalid Created Time calendar date/],
    [file.replace('Nov 2, 2026 12:15 PM', 'Nov 1, 2026 12:15 PM'), /CSV record 2: Last Updated Time precedes/],
    [file.replace('5103,Replace damaged USB-C dock', '5103,'), /CSV record 4: Subject/],
  ]) {
    const response = await request(dryRun, 'POST', { input: changedFile(badFile) }, owner);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error.message, message);
  }
  const lastDuplicate = file.lastIndexOf('Provision access');
  const conflict = changedFile(file.slice(0, lastDuplicate) + file.slice(lastDuplicate).replace('Provision access', 'Revoke access'));
  const rejected = await request(dryRun, 'POST', { input: conflict }, owner);
  assert.equal(rejected.status, 422);
  assert.match((await rejected.json()).error.message, /CSV record 14: Request ID IT-5102 conflicts/);
  assert.equal((await request(dryRun, 'POST', { input: { ...input, timezone: 'America/Chicago' } }, owner)).status, 422);

  const body = {
    input, reviewedFingerprint: review.fingerprint, operationKey: 'sdp-northwind-nov', acceptOmissions: true,
  };
  assert.equal((await request(base, 'POST', { ...body, acceptOmissions: false }, owner)).status, 422);
  assert.equal((await request(base, 'POST', body, other)).status, 409, 'A foreign owner cannot use this review');
  const job = await ok(base, 'POST', body, owner, 201);
  await complete(job.id, owner);
  assert.equal((await ok(base, 'POST', body, owner, 201)).id, job.id);

  const idFor = sourceId => review.records.find(row => row.sourceId === sourceId).targets[0].id;
  const incidentId = idFor('5101');
  const incident = await ok('/work/' + incidentId, 'GET', undefined, owner);
  assert.deepEqual(JSON.parse(incident.work.context_json), {
    importedFrom: 'servicedesk-plus', sourceTicketId: '5101', sourceStatus: 'Resolved', historyOnly: true,
  });
  assert.equal(incident.work.title, 'VPN says "denied", then reconnects');
  assert.equal(incident.work.kind, 'incident');
  assert.equal(incident.work.created_at, '2026-11-02T00:05:00.000Z');
  assert.equal(incident.work.updated_at, '2026-11-02T12:15:00.000Z');
  assert.equal(incident.work.state, 'paused');
  assert.equal(incident.work.sensitivity, 'restricted');
  assert.equal(incident.work.assignee_id, null);
  assert.equal(incident.messages[0].body, 'I can connect from home, but the client says "denied" after sleep.\nReproduced on Wi-Fi and Ethernet.');
  const access = await ok('/work/' + idFor('IT-5102'), 'GET', undefined, owner);
  assert.equal(access.work.kind, 'request');
  assert.equal(access.work.updated_at, access.work.created_at);
  const unicode = await ok('/work/' + idFor('5109'), 'GET', undefined, owner);
  assert.equal(unicode.work.title, 'New laptop, Québec office');
  assert.equal(await count('work_records'), 12);
  assert.equal(await count('execution_plans'), 0);
  assert.equal(await count('execution_outbox'), 0);
  assert.equal(await count('work_intake_events'), 0);

  const original = `${base}/${job.id}/artifacts/0`;
  assert.equal(await (await request(original, 'GET', undefined, owner)).text(), file);
  for (const auth of [employee, other]) {
    assert.equal((await request('/work/' + incidentId, 'GET', undefined, auth)).status, 404);
    assert.equal((await request(original, 'GET', undefined, auth)).status, 404);
    assert.equal((await request(`${base}/${job.id}/resume`, 'POST', {}, auth)).status, 404);
  }
  const repeat = await ok(base, 'POST', { ...body, operationKey: 'sdp-northwind-repeat' }, owner, 201);
  await complete(repeat.id, owner);
  assert.equal(await count('work_records'), 12, 'A new operation cannot duplicate the same source rows');
  assert.deepEqual(await ok('/work/' + incidentId, 'GET', undefined, owner), incident);
  const otherReview = await ok(dryRun, 'POST', { input }, other);
  assert.notEqual(otherReview.records[0].targets[0].id, review.records[0].targets[0].id);
  const otherJob = await ok(base, 'POST', { ...body, reviewedFingerprint: otherReview.fingerprint }, other, 201);
  await complete(otherJob.id, other);
  assert.equal(await count('work_records'), 24);
  for (const row of otherReview.records) {
    const target = '/work/' + row.targets[0].id;
    assert.equal((await request(target, 'GET', undefined, owner)).status, 404);
    assert.equal((await request(target, 'GET', undefined, other)).status, 200);
  }
  console.log('PASS ServiceDesk Plus Requests CSV review, quoted text and dates, duplicate handling, inert work and tenant isolation');
} finally {
  await harness.close();
}
