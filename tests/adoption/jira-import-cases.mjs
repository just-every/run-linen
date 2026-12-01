import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function jiraImportChecks({ ok, request, owner, foreign, employee, db }) {
  const base = '/adoption/jira-imports';
  const bytes = await readFile(new URL('./fixtures/jira/Jira.csv', import.meta.url));
  const input = {
    account: 'northwind',
    timezone: '-05:00',
    files: [{ name: 'Jira.csv', format: 'tickets-csv', base64: bytes.toString('base64') }],
  };
  const withCsv = text => ({ ...input, files: [{ ...input.files[0], base64: Buffer.from(text).toString('base64') }] });
  const dryRun = (auth, value = input) => ok(base + '/dry-run', 'POST', { input: value }, auth, 200, { 'X-Test-Read-Only': '1' });
  const jobBody = (review, operationKey, value = input) => ({ input: value, reviewedFingerprint: review.fingerprint, acceptOmissions: true, operationKey });
  async function complete(auth, job, count = 13) {
    let current = job;
    for (let i = 0; i < count && current.state !== 'completed'; i++) {
      current = await ok(base + '/' + job.id + '/resume', 'POST', {}, auth);
    }
    assert.equal(current.state, 'completed');
    assert.equal(current.checkpoint, count);
  }
  async function importedRows(workspace) {
    return (await db.prepare("SELECT id, requester_id FROM work_records WHERE workspace_id=? AND json_extract(context_json, '$.importedFrom')='jira' ORDER BY id")
      .bind(workspace).all()).results;
  }

  const workspace = (await ok('/session', 'GET', undefined, owner)).principal.workspaceId;
  const foreignWorkspace = (await ok('/session', 'GET', undefined, foreign)).principal.workspaceId;
  const review = await dryRun(owner);
  assert.deepEqual(await importedRows(workspace), []);
  assert.deepEqual([review.counts.input, review.counts.unique, review.counts.duplicates, review.counts.effects], [14, 13, 1, 13]);
  assert.equal(review.diagnostics.find(item => item.code === 'DUPLICATE_SOURCE')?.location.row, 16);
  const omitted = id => review.records.find(record => record.sourceId === id).omissions.map(item => item.field).filter(Boolean);
  assert.deepEqual(omitted('10701'), ['Project key', 'Project name', 'Priority', 'Resolution', 'Assignee', 'Assignee Id', 'Reporter', 'Custom field (Request Type)', 'Comment', 'Labels', 'requester']);
  assert.ok(!omitted('10702').includes('Comment'));
  assert.ok(omitted('10713').includes('Attachment'));
  assert.equal((await request(base + '/dry-run', 'POST', { input }, employee)).status, 403);
  assert.equal((await request(base, 'POST', jobBody(review, 'jira-import'), employee)).status, 403);
  assert.equal((await request(base + '/dry-run', 'POST', {}, employee)).status, 403);

  const csv = bytes.toString('utf8');
  const invalidDate = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('04/Nov/26 12:00 AM', '31/Nov/26 12:00 AM')) }, owner);
  assert.equal(invalidDate.status, 422);
  assert.match((await invalidDate.json()).error.message, /line 2 Created.*not a valid calendar time/);
  const duplicate = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('VPN says', 'VPN originally said')) }, owner);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'DUPLICATE_SOURCE_CONFLICT');
  const ambiguous = await request(base + '/dry-run', 'POST', { input: withCsv(csv.replace('Issue key,Issue id', 'Issue id,Issue id')) }, owner);
  assert.equal(ambiguous.status, 422);
  assert.match((await ambiguous.json()).error.message, /Ambiguous Jira CSV column: issue id/);
  const missingZone = await request(base + '/dry-run', 'POST', { input: { ...input, timezone: undefined } }, owner);
  assert.equal(missingZone.status, 422);
  assert.match((await missingZone.json()).error.message, /Set timezone/);
  const moved = { ...jobBody(review, 'jira-import'), input: { ...input, timezone: 'UTC' } };
  assert.equal((await request(base, 'POST', moved, owner)).status, 409, 'The source timezone is bound to review');
  const newLabels = csv.replace('Issue key,Issue id,Issue Type', 'Work item key,Work item id,Work type');
  assert.equal((await dryRun(owner, withCsv(newLabels))).counts.effects, 13);
  const twentyFourHour = csv.replaceAll('12:00 AM', '00:00').replaceAll('12:00 PM', '12:00');
  assert.equal((await dryRun(owner, withCsv(twentyFourHour))).counts.effects, 13);

  const body = jobBody(review, 'jira-import');
  const job = await ok(base, 'POST', body, owner, 201);
  assert.equal((await ok(base, 'POST', body, owner, 201)).id, job.id);
  await complete(owner, job);
  const nativeId = sourceId => review.records.find(record => record.sourceId === sourceId).targets[0].id;
  const incidentId = nativeId('10701');
  const incident = await ok('/work/' + incidentId, 'GET', undefined, owner);
  assert.equal(incident.work.title, 'VPN says "No route", Montréal office');
  assert.deepEqual([incident.work.kind, incident.work.created_at, incident.work.updated_at], ['incident', '2026-11-04T05:00:00.000Z', '2026-11-04T17:00:00.000Z']);
  assert.deepEqual(JSON.parse(incident.work.context_json), {
    historyOnly: true, importedFrom: 'jira', sourceKey: 'HELP-201', sourceStatus: 'Resolved', sourceTicketId: '10701', sourceType: 'Incident',
  });
  assert.deepEqual(incident.messages.map(message => message.body), ['À chaque connexion, le client affiche "No route".\r\nLe partage réseau ne répond plus.']);
  const blank = await ok('/work/' + nativeId('10702'), 'GET', undefined, owner);
  const noAccount = await ok('/work/' + nativeId('10703'), 'GET', undefined, owner);
  assert.equal(blank.work.title, 'New monitor for reception');
  assert.deepEqual(blank.messages, []);
  assert.notEqual(blank.work.requester_id, noAccount.work.requester_id, 'Missing reporter IDs do not merge historical people');
  const change = await ok('/work/' + nativeId('10705'), 'GET', undefined, owner);
  assert.equal(change.work.kind, 'request');
  assert.equal(JSON.parse(change.work.context_json).sourceType, 'Change');
  const leapDay = await ok('/work/' + nativeId('10707'), 'GET', undefined, owner);
  assert.equal(leapDay.work.title, 'カメラが認識されない');
  assert.equal(leapDay.work.created_at, '2024-03-01T04:59:00.000Z');
  const rows = await importedRows(workspace);
  assert.equal(rows.length, 13);
  const held = await db.prepare("SELECT count(*) n FROM work_records WHERE workspace_id=? AND json_extract(context_json, '$.importedFrom')='jira' AND state='paused' AND sensitivity='restricted' AND assignee_id IS NULL").bind(workspace).first();
  assert.equal(held.n, 13);
  const original = await request(base + '/' + job.id + '/artifacts/0', 'GET', undefined, owner);
  assert.equal(original.status, 200);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);

  const replay = await dryRun(owner);
  assert.deepEqual(replay.records, review.records);
  const replayJob = await ok(base, 'POST', jobBody(replay, 'jira-import-replay'), owner, 201);
  await complete(owner, replayJob);
  assert.deepEqual(await importedRows(workspace), rows);
  assert.deepEqual(await ok('/work/' + incidentId, 'GET', undefined, owner), incident);

  const lines = csv.split('\r\n');
  const slicedInput = withCsv(`${lines[0]}\r\n${lines.find(line => line.includes(',HELP-202,'))}\r\n`);
  const slicedReview = await dryRun(owner, slicedInput);
  assert.equal(slicedReview.records[0].targets[0].id, nativeId('10702'));
  const slicedJob = await ok(base, 'POST', jobBody(slicedReview, 'jira-sliced-replay', slicedInput), owner, 201);
  await complete(owner, slicedJob, 1);
  assert.deepEqual(await importedRows(workspace), rows);
  const conflictInput = withCsv(Buffer.from(slicedInput.files[0].base64, 'base64').toString('utf8').replace('New monitor', 'Different monitor'));
  const conflictReview = await dryRun(owner, conflictInput);
  const conflictJob = await ok(base, 'POST', jobBody(conflictReview, 'jira-changed-replay', conflictInput), owner, 201);
  const conflict = await request(`${base}/${conflictJob.id}/resume`, 'POST', {}, owner);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'SOURCE_ID_CONTENT_CONFLICT');
  assert.equal((await ok(`/work/${nativeId('10702')}`, 'GET', undefined, owner)).work.title, 'New monitor for reception');

  for (const auth of [foreign, employee]) {
    assert.equal((await request('/work/' + incidentId, 'GET', undefined, auth)).status, 404);
    assert.equal((await request(base + '/' + job.id + '/artifacts/0', 'GET', undefined, auth)).status, 404);
  }
  assert.equal((await request(base + '/' + job.id + '/resume', 'POST', {}, foreign)).status, 404);
  assert.deepEqual(await importedRows(foreignWorkspace), []);
  const foreignReview = await dryRun(foreign);
  assert.notEqual(foreignReview.fingerprint, review.fingerprint);
  assert.ok(foreignReview.records.every(record => record.targets[0].id !== nativeId(record.sourceId)));
  assert.equal((await request(base, 'POST', jobBody(review, 'jira-import'), foreign)).status, 409);
  const foreignJob = await ok(base, 'POST', jobBody(foreignReview, 'jira-import'), foreign, 201);
  await complete(foreign, foreignJob);
  assert.equal((await importedRows(foreignWorkspace)).length, 13);
  assert.deepEqual(await importedRows(workspace), rows);
  assert.equal((await request('/work/' + foreignReview.records[0].targets[0].id, 'GET', undefined, owner)).status, 404);

  // A comment-only identity must remove opaque CSV custody. Reusing the
  // identity in a different issue after erasure must also be refused.
  const author = 'comment-only-user-213';
  const extraCsv = 'Summary,Issue key,Issue id,Issue Type,Status,Created,Updated,Description,Comment\n'
    + `Historic request,HELP-301,10801,Service Request,Done,04/Nov/26 08:00,04/Nov/26 14:00,,04/Nov/26 12:00;${author};Private Jira history\n`;
  const extraInput = withCsv(extraCsv);
  const extraReview = await dryRun(owner, extraInput);
  const extraJob = await ok(base, 'POST', jobBody(extraReview, 'jira-comment-custody', extraInput), owner, 201);
  await complete(owner, extraJob, 1);
  const erased = await ok('/adoption/erase', 'POST', { identity: author }, owner);
  assert.equal(erased.state, 'completed', JSON.stringify(erased));
  assert.equal((await request(`${base}/${extraJob.id}/artifacts/0`, 'GET', undefined, owner)).status, 410);
  assert.equal((await request(`${base}/${job.id}/artifacts/0`, 'GET', undefined, owner)).status, 200);
  const postErasure = await request(`${base}/dry-run`, 'POST', { input: withCsv(extraCsv.replace('HELP-301,10801', 'HELP-302,10802')) }, owner);
  assert.equal(postErasure.status, 409);
  assert.equal((await postErasure.json()).error.code, 'identity_erased');
  console.log('PASS Jira Cloud CSV: omissions, native mapping, duplicate and sliced replay, conflict refusal, restricted originals, erasure and workspace isolation');
}
