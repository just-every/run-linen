import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function jiraJsonImportChecks({ ok, request, owner, employee, foreign, snapshot, h }) {
  const base = '/adoption/jira-imports';
  const files = await Promise.all(['issues.json', 'HELP-41-comments.json'].map(async name => ({
    name, base64: (await readFile(`tests/adoption/fixtures/jira/${name}`)).toString('base64'),
  })));
  const input = { account: 'synthetic-linen', files };
  const before = await snapshot();
  const preview = await ok(`${base}/dry-run`, 'POST', { input }, owner, 200, { 'X-Test-Read-Only': '1' });
  assert.equal(await snapshot(), before, 'Preview must not write a job, ticket, or artifact');
  assert.deepEqual(preview.jiraCounts, { issues: 2, publicComments: 1, privateComments: 3, omittedComments: 2 });
  assert.deepEqual(preview.issueKeys, { 10401: 'HELP-41', 10402: 'HELP-42' });
  assert.ok(preview.omissions.some(reason => /Attachments/.test(reason)));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'attachment')));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2004')));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2005' && /updated/.test(item.reason))));
  assert.ok(preview.records.some(row => row.omissions.some(item => item.field === 'comment 2005.author' && /active/.test(item.reason))));
  assert.doesNotMatch(JSON.stringify(preview), /Internal diagnostic|Unknown visibility content|Conflicting visibility content/);
  assert.equal((await request(`${base}/dry-run`, 'POST', { input }, employee)).status, 403);
  assert.equal((await request(base, 'GET', undefined, employee)).status, 403);

  const operationKey = 'jira-fixture-apply';
  const create = { input, reviewedFingerprint: preview.fingerprint, operationKey, acceptOmissions: true };
  assert.equal((await request(base, 'POST', { ...create, acceptOmissions: false }, owner)).status, 422);
  assert.equal((await request(base, 'POST', { ...create, input: { ...input, account: 'wrong-site' } }, owner)).status, 422);
  const renamed = { ...input, files: [{ ...files[0], name: 'renamed.json' }, files[1]] };
  assert.equal((await request(base, 'POST', { ...create, input: renamed }, owner)).status, 409);
  assert.equal(await snapshot(), before);
  const job = await ok(base, 'POST', create, owner, 201);
  const first = await ok(`${base}/${job.id}/apply`, 'POST', {}, owner);
  assert.equal(first.state, 'applying');
  assert.equal(first.checkpoint, 1);
  const ids = Object.fromEntries(preview.records.map(row => [preview.issueKeys[row.sourceId], row.targets[0].id]));
  const paths = Object.values(ids).map(id => `/work/${id}`);
  const between = await Promise.all(paths.map(path => request(path, 'GET', undefined, owner)));
  assert.deepEqual(between.map(r => r.status).sort(), [200, 404]);
  await h.stop();
  await h.start();

  assert.deepEqual((await ok(base, 'GET', undefined, owner)).jobs, [{ id: job.id, state: 'applying', checkpoint: 1, total: 2 }]);
  assert.deepEqual((await ok(base, 'GET', undefined, foreign)).jobs, []);
  assert.equal((await request(`${base}/${job.id}/resume`, 'POST', {}, foreign)).status, 404);
  assert.equal((await request(`${base}/${job.id}/tickets`, 'GET', undefined, foreign)).status, 404);
  const completed = await ok(`${base}/${job.id}/resume`, 'POST', {}, owner);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.checkpoint, 2);
  assert.deepEqual(await ok(`${base}/${job.id}/resume`, 'POST', {}, owner), completed);
  assert.equal((await ok(base, 'POST', create, owner, 201)).id, job.id);
  const importedTickets = await ok(`${base}/${job.id}/tickets`, 'GET', undefined, owner);
  assert.deepEqual(importedTickets.tickets, Object.entries(ids).map(([issueKey, id]) => ({ issueKey, id })));
  const replay = await ok(base, 'POST', { ...create, operationKey: 'jira-fixture-replay' }, owner, 201);
  assert.notEqual(replay.id, job.id);
  await ok(`${base}/${replay.id}/resume`, 'POST', {}, owner);
  assert.equal((await ok(`${base}/${replay.id}/resume`, 'POST', {}, owner)).state, 'completed');
  assert.deepEqual(await ok(`${base}/${replay.id}/tickets`, 'GET', undefined, owner), importedTickets);

  const ticket = await ok(`/work/${ids['HELP-41']}`, 'GET', undefined, owner);
  const second = await ok(`/work/${ids['HELP-42']}`, 'GET', undefined, owner);
  for (const [key, result] of [['HELP-41', ticket], ['HELP-42', second]]) {
    assert.equal(result.work.state, 'paused');
    assert.equal(result.work.sensitivity, 'restricted');
    assert.equal(result.work.assignee_id, null);
    assert.equal(JSON.parse(result.work.context_json).sourceIssueKey, key);
  }
  assert.equal(ticket.work.created_at, '2025-03-12T12:30:00.000Z');
  assert.equal(ticket.work.updated_at, '2025-03-12T14:00:00.000Z');
  assert.deepEqual(ticket.messages.map(m => [m.source_key, m.visibility]), [
    ['jira:description', 'private'], ['jira:comment:2001', 'public'], ['jira:comment:2002', 'private'], ['jira:comment:2005', 'private'],
  ]);
  assert.deepEqual(second.messages.map(m => [m.body, m.visibility]), [['Reserved a laptop.', 'private']]);
  const activity = await ok(`/work/${ids['HELP-41']}/activity`, 'GET', undefined, owner);
  assert.deepEqual(activity.items.map(event => [event.actor, event.at, event.visibility]), [
    ['Jordan Reporter', '2025-03-12T12:30:00.000Z', 'private'],
    ['Jordan Reporter', '2025-03-12T13:15:00.000Z', 'public'],
    ['Casey Technician', '2025-03-12T13:17:00.000Z', 'private'],
    ['Casey Technician', '2025-03-12T13:23:00.000Z', 'private'],
  ]);
  for (const unauthorized of [employee, foreign]) {
    assert.equal((await request(`/work/${ids['HELP-41']}`, 'GET', undefined, unauthorized)).status, 404);
    assert.equal((await request(`/work/${ids['HELP-41']}/activity`, 'GET', undefined, unauthorized)).status, 404);
    assert.ok([403, 404].includes((await request(`${base}/${job.id}/artifacts/1`, 'GET', undefined, unauthorized)).status));
    assert.ok([403, 404].includes((await request(`${base}/${job.id}/tickets`, 'GET', undefined, unauthorized)).status));
  }

  const db = await h.db();
  const count = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()).n;
  assert.equal(await count("SELECT count(*) n FROM work_records WHERE json_extract(context_json,'$.importedFrom')='jira' AND json_extract(context_json,'$.sourceIssueId') IS NOT NULL"), 2);
  assert.equal(await count('SELECT count(*) n FROM execution_outbox WHERE work_id IN (?,?)', ...Object.values(ids)), 0);
  assert.equal(await count('SELECT count(*) n FROM work_commitments WHERE work_id IN (?,?)', ...Object.values(ids)), 0);
  const originals = await ok(`${base}/${job.id}/artifacts`, 'GET', undefined, owner);
  const commentFile = originals.artifacts.findIndex(artifact => artifact.name === files[1].name);
  assert.notEqual(commentFile, -1);
  const artifactPath = `${base}/${job.id}/artifacts/${commentFile}`;
  const artifact = await request(artifactPath, 'GET', undefined, owner);
  assert.equal(artifact.status, 200);
  assert.equal(Buffer.from(await artifact.arrayBuffer()).toString('base64'), files[1].base64);

  const erasure = await ok('/adoption/erase', 'POST', { identity: 'historical-technician' }, owner);
  assert.ok(!erasure.pendingDomains.includes('freshservice-import'), JSON.stringify(erasure));
  assert.equal((await request(artifactPath, 'GET', undefined, owner)).status, 410);
  assert.equal((await request(`${base}/dry-run`, 'POST', { input }, owner)).status, 409);
  const erased = await ok(`/work/${ids['HELP-41']}`, 'GET', undefined, owner);
  assert.ok(erased.messages.every(message => message.body === '[erased]'));
  console.log('PASS saved Jira Cloud issue and JSM comment import: read-only preview, restricted paused history, source attribution and visibility, durable restart, tenant scope and erasure');
}
