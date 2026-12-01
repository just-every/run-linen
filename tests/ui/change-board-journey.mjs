import assert from 'node:assert/strict';
import { action, apiFor, local, signIn } from './connected-helpers.mjs';
import { captureJourney } from './viewport-evidence.mjs';

export async function changeBoardJourney({ browser, page, api, base, out }) {
  const session = await api('/session');
  const email = 'cab-reviewer@example.test';
  const password = 'synthetic-Linen-CAB-browser-2026';
  const reviewer = await api('/members', { name: 'CAB Reviewer', email, password, roles: ['approver'] });
  const ci = await api('/services', {
    name: 'Board identity service', description: 'Employee sign-in', businessImpact: 'Sign-in changes affect all staff',
    source: 'Reviewed service register', observedAt: new Date().toISOString(),
  });
  const draft = {
    risk: 'Sign-in and backout need review', impact: 'All staff', services: [ci.id], cohorts: ['staff'], canaryCohorts: ['staff'],
    riskAnswers: { userFacingOutage: true, untestedBackout: true, firstOfKind: true, touchesSecurity: true },
    window: { start: '2032-05-01T00:00:00Z', end: '2032-05-01T02:00:00Z' },
    implementation: { release: 'new' }, compensation: { release: 'prior' },
    visibility: 'restricted', participants: [reviewer.id],
  };
  const original = await api('/changes', { ...draft, title: 'Rotate identity certificate' });
  const first = await api('/changes/' + original.id, { revision: original.revision, title: 'Rotate the production identity certificate' }, 'PATCH');
  const second = await api('/changes', { ...draft, title: 'Replace identity backup routing' });
  assert.equal(first.data.approvalPath, 'cab');
  assert.equal(first.data.implementationRevision, 2);

  await page.goto(base + '/app#/changes');
  const { id: meetingId } = await action(page, 'Schedule a board meeting', {
    title: 'Identity change board', startsAt: local(3600000), quorum: 2,
    voterIds: [session.principal.userId, reviewer.id], changeIds: [first.id, second.id],
  }, '/change-board', 'Schedule meeting', 201);
  const agenda = page.getByRole('article', { name: 'Identity change board', exact: true });
  await agenda.getByRole('link', { name: first.data.title, exact: true }).waitFor();
  await agenda.getByRole('link', { name: second.data.title, exact: true }).waitFor();
  assert.equal(await agenda.getByRole('listitem').count(), 2);
  await agenda.getByText(/Eligible voters · .*CAB Reviewer/).waitFor();
  await captureJourney(page, { path: out + '/CHANGE-003-agenda.png', fullPage: true });

  const votePath = id => '/changes/' + id + '/board-votes';
  await agenda.getByRole('link', { name: first.data.title, exact: true }).click();
  const ownerVote = await action(page, 'Cast a board vote', {
    choice: 'approve', reason: 'The verification plan covers staff sign-ins.',
  }, votePath(first.id), 'Record vote');
  assert.equal(ownerVote.data.state, 'draft', 'One approval leaves the change pending');
  assert.deepEqual(ownerVote.data.authorizations, []);
  assert.equal(ownerVote.data.cabReviews[0].minutes, undefined);
  await page.getByText('Board decision pending', { exact: true }).waitFor();
  await page.getByRole('region', { name: 'Board votes and minutes' }).getByText('The verification plan covers staff sign-ins.', { exact: true }).waitFor();

  const context = await browser.newContext({ timezoneId: 'UTC' });
  try {
    const voterPage = await context.newPage();
    await signIn(voterPage, base, email, password);
    await voterPage.goto(base + '/app#/changes/' + first.id);
    const approved = await action(voterPage, 'Cast a board vote', {
      choice: 'approve', reason: 'The rollback restores the prior certificate.',
    }, votePath(first.id), 'Record vote');
    assert.equal(approved.data.state, 'authorized');
    assert.equal(approved.data.authorizations[0].implementationRevision, first.data.implementationRevision);
    assert.equal(approved.data.authorizations[0].meetingId, meetingId);
    assert.deepEqual(approved.data.authorizations[0].grantReferences, []);
    assert.equal(approved.data.cabReviews[0].minutes.outcome, 'approved');
    assert.deepEqual(approved.data.cabReviews[0].minutes.decidingVoterIds, [session.principal.userId, reviewer.id]);
    await page.reload();
    const minutes = page.getByRole('region', { name: 'Board votes and minutes', exact: true });
    await minutes.getByText(/Minutes · Approved/).waitFor();
    await minutes.getByText(/Revision 2 · Quorum 2/).waitFor();
    await minutes.getByText('The rollback restores the prior certificate.', { exact: true }).waitFor();
    await captureJourney(page, { path: out + '/CHANGE-003-minutes.png', fullPage: true });

    await page.goto(base + '/app#/changes/' + second.id);
    await page.getByText('Board decision pending', { exact: true }).waitFor();
    await action(page, 'Cast a board vote', { choice: 'reject', reason: 'Backout testing is incomplete.' },
      votePath(second.id), 'Record vote');
    await voterPage.goto(base + '/app#/changes/' + second.id);
    const rejected = await action(voterPage, 'Cast a board vote', { choice: 'reject', reason: 'Review the fallback before resubmitting.' },
      votePath(second.id), 'Record vote');
    assert.equal(rejected.data.state, 'rejected');
    const reader = await apiFor(voterPage)('/changes/' + second.id);
    assert.equal(reader.data.cabReviews[0].minutes.outcome, 'rejected');
    await voterPage.getByText(/Minutes · Rejected/).waitFor();
  } finally {
    await context.close();
  }
}
