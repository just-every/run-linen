import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { apiFor, finishFirstRun, signIn } from './connected-helpers.mjs';

const base = process.env.LINEN_TEST_URL;
if (!base) throw Error('Start with node tests/ui/run.mjs tests/ui/recovery-browser.mjs');
const browser = await chromium.launch({
  executablePath: process.env.LINEN_CHROMIUM_EXECUTABLE || undefined,
  headless: true,
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
});
const password = 'synthetic-recovery-browser-2026';
const errors = [];
async function openPage(width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, timezoneId: 'UTC' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  return page;
}
const section = page => page.getByRole('region', { name: 'Recovery confirmation', exact: true });
const askButton = page => section(page).getByRole('button', { name: 'Ask employee to confirm recovery', exact: true });
const view = (page, id) => page.goto(`${base}/app#/work/${id}`);
async function status(page, id, body, expected) {
  const { csrfToken } = await apiFor(page)('/session');
  const response = await page.request.post(`${base}/api/v1/work/${id}/recovery`, {
    headers: { 'X-Linen-CSRF': csrfToken, Origin: base }, data: body,
  });
  const result = await response.json();
  assert.equal(response.status(), expected, JSON.stringify(result));
  return result;
}
async function clickRecovery(page, id, button) {
  const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/work/${id}/recovery`));
  await button.click();
  const result = await response;
  assert.equal(result.status(), 200, await result.text());
}

try {
  const agent = await openPage();
  await agent.goto(base + '/app');
  await agent.getByLabel('Your name').fill('Recovery test owner');
  await agent.getByLabel('Workspace name').fill('Recovery browser workspace');
  await agent.getByLabel('Work email').fill('recovery-owner@example.test');
  await agent.getByLabel('Password', { exact: true }).fill(password);
  await agent.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await agent.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
  await finishFirstRun(agent, base);
  const api = apiFor(agent);
  const employeeEmail = 'affected-employee@example.test', colleagueEmail = 'recovery-colleague@example.test';
  const employee = await api('/members', { name: 'Affected employee', email: employeeEmail, password, roles: ['employee'] });
  await api('/members', { name: 'Colleague', email: colleagueEmail, password, roles: ['employee'] });
  const operatorEmail = 'recovery-operator@example.test';
  const operator = await api('/members', { name: 'Service agent', email: operatorEmail, password, roles: ['operator'] });
  const affected = await openPage(390), colleague = await openPage(), serviceAgent = await openPage();
  await signIn(affected, base, employeeEmail, password);
  await signIn(colleague, base, colleagueEmail, password);
  await signIn(serviceAgent, base, operatorEmail, password);

  // The requester can read the ticket and share it. Only its affected employee can answer the check.
  const ticket = await api('/work', { title: 'Printer stops in the middle of a job', body: 'The office printer stops printing after the first page.',
    kind: 'incident', beneficiaryId: employee.id, deduplicationKey: 'recovery-printer' });
  await api(`/work/${ticket.id}/shares`, { email: colleagueEmail });
  await view(serviceAgent, ticket.id);
  await section(serviceAgent).getByLabel('Resolution code for confirmed recovery').selectOption('Solved (permanent fix)');
  await clickRecovery(serviceAgent, ticket.id, askButton(serviceAgent));
  await section(serviceAgent).getByText('Waiting for the affected employee to confirm recovery.', { exact: true }).waitFor();
  const waiting = await api(`/work/${ticket.id}`);
  assert.equal(waiting.work.state, 'paused');
  assert.equal(waiting.recovery.state, 'pending');
  assert.equal(waiting.recovery.canConfirm, false);
  await status(agent, ticket.id, { action: 'works', revision: waiting.work.revision }, 403);
  await view(colleague, ticket.id);
  await colleague.getByText('Shared with you. You can read and reply to its public messages.', { exact: true }).waitFor();
  assert.equal(await section(colleague).getByRole('button').count(), 0);
  await status(colleague, ticket.id, { action: 'works', revision: waiting.work.revision }, 404);
  await status(colleague, ticket.id, { action: 'still_broken', revision: waiting.work.revision }, 404);
  assert.equal((await api(`/work/${ticket.id}`)).work.revision, waiting.work.revision);
  await api(`/work/${ticket.id}/commands`, { revision: waiting.work.revision, command: 'assign', reason: 'Route to the service agent', assigneeId: operator.id });
  const reassigned = await api(`/work/${ticket.id}`);
  assert.equal(reassigned.work.paused_at, waiting.work.paused_at);
  assert.equal(reassigned.recovery.state, 'pending');

  await view(affected, ticket.id);
  await section(affected).getByText('Can you work again?', { exact: true }).waitFor();
  await clickRecovery(affected, ticket.id, section(affected).getByRole('button', { name: 'It works', exact: true }));
  await affected.reload();
  await section(affected).getByText('Employee confirmed recovery.', { exact: true }).waitFor();
  const confirmed = await api(`/work/${ticket.id}`);
  assert.equal(confirmed.work.state, 'closed');
  assert.equal(confirmed.recovery.state, 'employee_confirmed');
  assert.ok(confirmed.messages.some(message => message.author_id === employee.id && message.body === 'Employee confirmed recovery.'));
  assert.equal((await api(`/work/${ticket.id}/desk`)).resolution.code, 'Solved (permanent fix)');
  await status(affected, ticket.id, { action: 'works', revision: waiting.work.revision }, 409);

  // A later negative report reopens a previously confirmed ticket without erasing its earlier evidence.
  await clickRecovery(affected, ticket.id, section(affected).getByRole('button', { name: 'Still broken', exact: true }));
  assert.equal((await api(`/work/${ticket.id}`)).work.state, 'open');
  await view(agent, ticket.id);
  await section(agent).getByLabel('Resolution code for confirmed recovery').selectOption('Solved (workaround)');
  await clickRecovery(agent, ticket.id, askButton(agent));
  await affected.reload();
  await section(affected).getByText('Can you work again?', { exact: true }).waitFor();
  await clickRecovery(affected, ticket.id, section(affected).getByRole('button', { name: 'Still broken', exact: true }));
  await section(affected).getByText(/This request is back in the queue/).waitFor();
  const reopened = await api(`/work/${ticket.id}`);
  assert.equal(reopened.work.state, 'open');
  assert.equal(reopened.work.assignee_id, operator.id);
  assert.equal(reopened.recovery.state, 'still_broken');
  assert.ok(reopened.messages.some(message => message.author_id === employee.id && /still broken/.test(message.body)));
  await affected.goto(`${base}/app#/work`);
  const queue = affected.getByRole('region', { name: 'Request queue', exact: true });
  await queue.getByRole('button', { name: /^Open/ }).click();
  await queue.getByText(ticket.title, { exact: true }).waitFor();

  const machine = await api('/work', { title: 'Printer with an independent probe', body: 'This printer has a configured machine check.',
    beneficiaryId: employee.id, deduplicationKey: 'recovery-machine' });
  const verifier = await api('/connections', { provider: 'workflow-probe', name: 'Fixture observer',
    config: { url: 'https://probe.example.com/observe', allowedHosts: ['probe.example.com'] } });
  const effect = await api('/connections', { provider: 'microsoft-graph', name: 'Fixture directory',
    config: { tenantId: '11111111-1111-1111-1111-111111111111' } });
  const machinePlan = (workId, revision) => api('/plans', { workId, revision, idempotencyKey: `recovery-machine-plan-${workId}`, steps: [{
    action: 'group.add', actionVersion: 1, target: 'printer-operators', beneficiaryId: 'provider-staff',
    connectionId: effect.id, grantId: 'fixture-proposal-only', grantVersion: 1, verifierConnectionId: verifier.id,
  }] });
  await machinePlan(machine.id, machine.revision);
  await view(agent, machine.id);
  await agent.getByRole('heading', { name: machine.title, exact: true }).waitFor();
  assert.equal(await askButton(agent).count(), 0);
  const denied = await status(agent, machine.id, { action: 'ask', revision: machine.revision }, 409);
  assert.equal(denied.error.code, 'machine_check_configured');

  const lateMachine = await api('/work', { title: 'Printer with a newly configured probe', body: 'Add a check after asking.',
    beneficiaryId: employee.id, deduplicationKey: 'recovery-late-machine' });
  const pending = await status(agent, lateMachine.id, { action: 'ask', revision: lateMachine.revision }, 200);
  await machinePlan(lateMachine.id, pending.revision);
  await view(affected, lateMachine.id);
  await section(affected).getByText('The service team has a machine check for recovery.', { exact: true }).waitFor();
  assert.equal(await section(affected).getByRole('button', { name: 'It works', exact: true }).count(), 0);
  const lateDenied = await status(affected, lateMachine.id, { action: 'works', revision: pending.revision }, 409);
  assert.equal(lateDenied.error.code, 'machine_check_configured');
  await clickRecovery(affected, lateMachine.id, section(affected).getByRole('button', { name: 'Still broken', exact: true }));
  assert.equal((await api(`/work/${lateMachine.id}`)).work.state, 'open');
  assert.deepEqual(errors, []);
  console.log('PASS employee recovery confirmation, reopening, employee-only answers and configured verifier precedence.');
} finally {
  await browser.close();
}
