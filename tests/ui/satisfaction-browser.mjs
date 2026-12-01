import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { apiFor, finishFirstRun, requestWork, signIn } from './connected-helpers.mjs';

const base = process.env.LINEN_TEST_URL;
if (!base) throw Error('Run through tests/ui/run.mjs tests/ui/satisfaction-browser.mjs');
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
});
const owner = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const requester = await browser.newPage({ viewport: { width: 390, height: 844 } });
const password = 'synthetic-survey-browser-2026';
const api = apiFor(owner);
const errors = [];
for (const page of [owner, requester]) page.on('pageerror', error => errors.push(String(error)));

async function expectRefusal(page, path, status, code, body) {
  const refused = await page.evaluate(async ({ path, body }) => {
    const session = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1' + path, body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Linen-CSRF': session.csrfToken },
      body: JSON.stringify(body),
    } : undefined);
    return { status: response.status, code: (await response.json()).error?.code };
  }, { path, body });
  assert.deepEqual(refused, { status, code });
}

async function resolveRequest(id) {
  await owner.goto(base + '/app#/work/' + id);
  await owner.getByText('Service controls', { exact: true }).click();
  await owner.getByRole('button', { name: 'Close', exact: true }).click();
  await owner.getByLabel('Close notes', { exact: true }).fill('The employee can use the equipment again.');
  const closed = owner.waitForResponse(response => response.url().endsWith(`/work/${id}/commands`) && response.request().method() === 'POST');
  await owner.getByRole('button', { name: 'Save to this conversation' }).click();
  const response = await closed;
  assert.equal(response.status(), 200, await response.text());
  assert.equal((await response.json()).state, 'closed');
}

try {
  await owner.goto(base + '/app');
  await owner.getByLabel('Your name').fill('Survey Desk Owner');
  await owner.getByLabel('Workspace name').fill('Survey Service Desk');
  await owner.getByLabel('Work email').fill('survey-owner@example.test');
  await owner.getByLabel('Password', { exact: true }).fill(password);
  await owner.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await owner.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
  await finishFirstRun(owner, base);

  const requesterEmail = 'survey-requester@example.test';
  await api('/members', { name: 'Survey Requester', email: requesterEmail, password, roles: ['employee'] });
  const agent = await api('/members', { name: 'Sam Service', email: 'survey-agent@example.test', password, roles: ['operator'] });
  const group = await api('/work-groups', { name: 'Desktop Support' });
  await api(`/work-groups/${group.id}/members`, { userId: agent.id });
  await signIn(requester, base, requesterEmail, password);

  const titles = ['My external display is blank', 'My keyboard needs to be replaced'];
  const ids = [];
  for (const title of titles) {
    const id = await requestWork(requester, base, title);
    const { work } = await api('/work/' + id);
    await api(`/work/${id}/group`, { groupId: group.id, assigneeId: agent.id, revision: work.revision });
    const surveyPath = `/work/${id}/satisfaction`;
    await expectRefusal(requester, surveyPath, 409, 'survey_unavailable', { rating: 'satisfied' });
    await resolveRequest(id);
    assert.equal((await api('/work/' + id)).satisfaction, undefined, 'staff cannot see the requester survey');
    ids.push(id);
  }

  const survey = requester.getByRole('region', { name: 'Satisfaction survey', exact: true });
  await requester.goto(base + '/app#/work/' + ids[1]);
  await survey.getByRole('button', { name: 'Send feedback' }).waitFor();
  await expectRefusal(owner, `/work/${ids[1]}/satisfaction`, 403, 'survey_requester', { rating: 'satisfied' });
  await expectRefusal(requester, '/reports/satisfaction', 403, 'forbidden');

  // Changing assignment after closing keeps the original group and agent on the invitation.
  const moved = await api('/work/' + ids[1]);
  const otherGroup = await api('/work-groups', { name: 'Hardware Follow-up' });
  await api(`/work/${ids[1]}/group`, { groupId: otherGroup.id, assigneeId: null, revision: moved.work.revision });
  await requester.goto(base + '/app#/work/' + ids[0]);
  const question = survey.getByLabel('How satisfied were you with the help you received?');
  const comment = 'The replacement display was ready the same day.';
  await question.selectOption('satisfied');
  await survey.getByLabel('Comment (optional)').fill(comment);
  await survey.getByRole('button', { name: 'Send feedback' }).click();
  await survey.getByRole('status').getByText('Thank you for your feedback.').waitFor();
  await requester.reload();
  await survey.getByRole('status').getByText('Thank you for your feedback.').waitFor();
  await expectRefusal(requester, `/work/${ids[0]}/satisfaction`, 409, 'survey_answered', {
    rating: 'dissatisfied', comment: 'Duplicate replacement text',
  });

  await owner.getByRole('link', { name: 'Reports', exact: true }).click();
  const report = owner.getByRole('region', { name: 'Satisfaction surveys', exact: true });
  await report.getByRole('region', { name: 'By group' }).getByRole('row', { name: 'Desktop Support 2 1 50% 1', exact: true }).waitFor();
  await report.getByRole('region', { name: 'By agent' }).getByRole('row', { name: 'Sam Service 2 1 50% 1', exact: true }).waitFor();
  await report.getByText('Recent survey comments', { exact: true }).click();
  await report.getByText(comment, { exact: true }).waitFor();
  const result = await api('/reports/satisfaction');
  const counts = { invitations: 2, responses: 1, satisfied: 1, responseRate: 0.5 };
  assert.deepEqual(result.byGroup, [{ dimension: 'group', id: group.id, name: 'Desktop Support', ...counts }]);
  assert.deepEqual(result.byAgent, [{ dimension: 'agent', id: agent.id, name: 'Sam Service', ...counts }]);
  assert.deepEqual(result.recentComments, [{ rating: 'satisfied', comment }]);
  assert.deepEqual(errors, []);
  console.log('PASS portal satisfaction survey: one requester response from two invitations, with staff and duplicate submissions refused.');
} finally {
  await browser.close();
}
