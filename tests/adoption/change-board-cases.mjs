import assert from 'node:assert/strict';

export async function attachArchiveBoard(ok, auth, ownerId) {
  const service = await ok('/services', 'POST', {
    name: 'Portable board CI', description: 'Board archive proof', businessImpact: 'Sign-ins',
    source: 'Reviewed register', observedAt: new Date().toISOString(),
  }, auth, 201);
  const change = await ok('/changes', 'POST', {
    title: 'Portable board change', risk: 'Certificate rotation', impact: 'Sign-in', services: [service.id],
    window: { start: '2032-05-01T00:00:00Z', end: '2032-05-01T02:00:00Z' },
    cohorts: ['staff'], canaryCohorts: ['staff'], implementation: { release: 'new' }, compensation: { release: 'prior' },
    riskAnswers: { userFacingOutage: true, untestedBackout: true, firstOfKind: true, touchesSecurity: true },
  }, auth, 201);
  const meeting = await ok('/change-board', 'POST', {
    title: 'Portable board meeting', startsAt: '2032-04-30T12:00:00Z', voterIds: [ownerId], quorum: 1,
    agenda: [{ id: change.id, revision: change.revision }],
  }, auth, 201);
  const scheduled = await ok('/changes/' + change.id, 'GET', undefined, auth);
  await ok('/changes/' + change.id + '/board-votes', 'POST', {
    meetingId: meeting.id, revision: scheduled.revision, choice: 'approve', reason: 'Archive this board decision',
  }, auth);
}

export async function checkArchiveBoard(ok, request, auth) {
  const meeting = (await ok('/change-board', 'GET', undefined, auth)).items.find(item => item.title === 'Portable board meeting');
  assert.ok(meeting);
  assert.equal(meeting.agenda.length, 1);
  assert.equal(meeting.agenda[0].outcome, 'superseded');
  const path = '/changes/' + meeting.agenda[0].id;
  const change = await ok(path, 'GET', undefined, auth);
  assert.equal(change.data.state, 'imported-review');
  assert.deepEqual(change.data.authorizations, []);
  assert.equal(change.data.cabReviews[0].meetingId, meeting.id);
  assert.equal(change.data.cabReviews[0].minutes.outcome, 'approved');
  assert.equal((await request(path + '/board-votes', 'POST', {
    meetingId: meeting.id, revision: change.revision, choice: 'approve', reason: 'Historical vote cannot be reused',
  }, auth)).status, 409);
  console.log('PASS CHANGE-003 native archive: agenda references and minutes stay readable with historical authority held');
}
