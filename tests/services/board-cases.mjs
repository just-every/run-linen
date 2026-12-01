import assert from 'node:assert/strict';

export async function boardChecks({ request, ok, db, serviceId, changeBody }) {
  const owner = { 'x-user': 'owner', 'x-roles': '["owner"]' };
  const approver = { 'x-user': 'approver', 'x-roles': '["approver"]' };
  const operator = { 'x-user': 'operator', 'x-roles': '["operator"]' };
  const otherWorkspace = { ...owner, 'x-workspace': 'w2' };
  const draft = {
    ...changeBody, services: [serviceId], visibility: 'restricted', participants: ['approver'],
    window: { start: '2032-04-02T12:00:00Z', end: '2032-04-02T13:00:00Z' },
    riskAnswers: { userFacingOutage: true, untestedBackout: true, firstOfKind: true, touchesSecurity: true },
  };
  const first = await ok('POST', '/changes', { ...draft, title: 'CAB concurrency check' }, owner);
  const second = await ok('POST', '/changes', { ...draft, title: 'CAB revision check' }, owner);
  const meeting = {
    title: 'Workspace-only change board', startsAt: '2032-04-01T12:00:00Z', quorum: 2, voterIds: ['owner', 'approver'],
    agenda: [first, second].map(({ id, revision }) => ({ id, revision })),
  };
  assert.equal((await request('POST', '/change-board', meeting, operator)).status, 403);
  assert.equal((await request('POST', '/change-board', meeting, otherWorkspace)).status, 400, 'Voters belong to the scheduling workspace');
  assert.equal((await request('POST', '/change-board', { ...meeting, voterIds: ['owner'], quorum: 1 }, otherWorkspace)).status, 404);
  assert.equal((await request('POST', '/change-board', { ...meeting, quorum: 3 }, owner)).status, 400);
  assert.equal((await request('POST', '/change-board', { ...meeting, agenda: [
    meeting.agenda[0], { ...meeting.agenda[1], revision: second.revision - 1 },
  ] }, owner)).status, 409);
  assert.deepEqual((await ok('GET', '/change-board', null, owner)).items, [], 'A stale agenda commits nothing');
  assert.deepEqual(await ok('GET', '/changes/' + first.id, null, owner), first);

  const schedules = await Promise.all([request('POST', '/change-board', meeting, owner), request('POST', '/change-board', meeting, owner)]);
  assert.deepEqual(schedules.map(result => result.status).sort(), [201, 409], JSON.stringify(schedules));
  const meetingId = schedules.find(result => result.status === 201).json.id;
  assert.deepEqual((await ok('GET', '/change-board', null, otherWorkspace)).items, []);
  assert.deepEqual((await ok('GET', '/change-board', null, operator)).items, []);
  const vote = (record, who) => request('POST', '/changes/' + record.id + '/board-votes', {
    revision: record.revision, meetingId, choice: 'approve', reason: 'Checked the current plan',
  }, who);
  const approved = record => ({ revision: record.revision, reason: 'Bypass attempt', grantReferences: [{ id: 'g', version: 1 }] });
  const waiting = await ok('GET', '/changes/' + first.id, null, owner);
  assert.equal((await request('POST', '/changes/' + first.id + '/authorize', approved(waiting), owner)).status, 409);
  const votes = await Promise.all([vote(waiting, owner), vote(waiting, approver)]);
  assert.deepEqual(votes.map(result => result.status).sort(), [200, 409], 'Concurrent votes cannot overwrite each other');
  const voted = votes.find(result => result.status === 200).json;
  assert.equal((await request('POST', '/changes/' + first.id + '/grants', approved(voted), owner)).json.error.code, 'board_review');
  const firstVoter = voted.data.cabReviews[0].votes[0].personId;
  assert.equal((await vote(voted, firstVoter === 'owner' ? owner : approver)).json.error.code, 'board_vote_exists');
  const decided = await vote(voted, firstVoter === 'owner' ? approver : owner);
  assert.equal(decided.status, 200);
  assert.equal(decided.json.data.cabReviews[0].minutes.outcome, 'approved');
  assert.equal((await request('POST', '/changes/' + first.id + '/dispatch', {
    revision: decided.json.revision, phase: 'canary', idempotencyKey: 'board-approval-alone',
  }, owner)).json.error.code, 'authorization', 'Approval does not grant execution rights');
  const bound = await ok('POST', '/changes/' + first.id + '/grants', approved(decided.json), owner);
  assert.deepEqual(bound.data.authorizations.at(-1).grantReferences, [{ id: 'g', version: 1 }]);

  const currentSecond = await ok('GET', '/changes/' + second.id, null, owner);
  const revision = await ok('PATCH', '/changes/' + second.id, { revision: currentSecond.revision, title: 'CAB amended plan' }, owner);
  assert.equal((await vote(revision, approver)).json.error.code, 'board_review', 'An agenda cannot approve an amended plan');
  assert.equal((await request('POST', '/changes/' + second.id + '/authorize', approved(revision), owner)).status, 409);
  const newMeeting = await ok('POST', '/change-board', { ...meeting, agenda: [{ id: revision.id, revision: revision.revision }] }, owner);
  const revised = await ok('GET', '/changes/' + second.id, null, owner);
  await ok('POST', '/changes/' + second.id + '/board-votes', {
    revision: revised.revision, meetingId: newMeeting.id, choice: 'approve', reason: 'First approval',
  }, approver);
  await db.prepare("UPDATE memberships SET active=0 WHERE workspace_id='w1' AND user_id='approver'").run();
  try {
    const current = await ok('GET', '/changes/' + second.id, null, owner);
    assert.equal((await request('POST', '/changes/' + second.id + '/board-votes', {
      revision: current.revision, meetingId: newMeeting.id, choice: 'approve', reason: 'Revoked voter',
    }, approver)).status, 404);
    const last = await ok('POST', '/changes/' + second.id + '/board-votes', {
      revision: current.revision, meetingId: newMeeting.id, choice: 'approve', reason: 'Only live approval',
    }, owner);
    assert.equal(last.data.cabReviews.at(-1).minutes.outcome, 'no-decision', 'Revoked votes no longer count toward quorum');
    assert.deepEqual(last.data.authorizations, []);
  } finally {
    await db.prepare("UPDATE memberships SET active=1 WHERE workspace_id='w1' AND user_id='approver'").run();
  }
}
