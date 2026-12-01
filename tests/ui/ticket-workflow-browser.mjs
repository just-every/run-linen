import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { action, apiFor, finishFirstRun, signIn } from './connected-helpers.mjs';

const base = process.env.LINEN_TEST_URL;
if (!base) throw Error('Use tests/ui/run.mjs tests/ui/ticket-workflow-browser.mjs');
const password = 'synthetic-workflow-browser-1';
const noticeTitle = 'Ticket routed to your support group';
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
});

try {
  const owner = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  owner.on('pageerror', error => errors.push(String(error)));
  await owner.goto(base + '/app');
  await owner.getByLabel('Your name').fill('Avery Owner');
  await owner.getByLabel('Workspace name').fill('Northstar Studio');
  await owner.getByLabel('Work email').fill('avery@northstar.example');
  await owner.getByLabel('Password', { exact: true }).fill(password);
  await owner.getByRole('button', { name: 'Create workspace' }).click();
  await owner.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
  await finishFirstRun(owner, base);

  const api = apiFor(owner);
  const leads = [];
  for (const [name, email] of [['Jordan Lead', 'jordan@northstar.example'], ['Casey Lead', 'casey@northstar.example']]) {
    const member = await api('/members', { name, email, password, roles: ['operator'] });
    const page = await browser.newPage();
    await signIn(page, base, email, password);
    leads.push({ name, id: member.id, page, api: apiFor(page) });
  }
  const [jordan, casey] = leads;
  const notices = async lead => (await lead.api('/notification-inbox')).items.filter(item => item.subject === noticeTitle);
  const ticket = (title, extra = {}) => api('/work', { title, body: title, deduplicationKey: title, ...extra });
  const work = async id => (await api(`/work/${id}`)).work;
  const assignments = async id => (await api(`/work/${id}/assignments`)).items;

  async function submit(page, path, button, status) {
    const response = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === 'POST');
    await button.click();
    const result = await response;
    assert.equal(result.status(), status, await result.text());
    return result;
  }

  async function requestStatus(page, path, body) {
    return page.evaluate(async ({ path, body }) => {
      const session = await (await fetch('/api/v1/session')).json();
      return (await fetch('/api/v1' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-Linen-CSRF': session.csrfToken },
        body: body ? JSON.stringify(body) : undefined,
      })).status;
    }, { path, body });
  }

  async function classify(id, priority, category = 'hardware') {
    const path = `/work/${id}/classification`, current = await api(path);
    return api(path + '/override', {
      revision: current.revision, workRevision: current.workRevision, type: 'incident',
      category, subcategory: category === 'hardware' ? 'laptop' : 'vpn', priority,
      impact: 'high', urgency: 'high', reason: 'Reviewed during triage',
    });
  }

  await owner.getByRole('link', { name: 'Settings', exact: true }).click();
  await owner.getByRole('link', { name: 'Ticket workflow', exact: true }).click();
  await owner.getByRole('heading', { name: 'No workflow published', exact: true }).waitFor();
  await owner.getByText('Add a support group and designate a lead below to start.', { exact: true }).waitFor();
  const hardware = await action(owner, 'Add support group', { name: 'Hardware Support' }, '/work-groups', 'Create group', 201);
  await api(`/work-groups/${hardware.id}/members`, { userId: casey.id, lead: false });
  await action(owner, 'Designate a lead for Hardware Support', { userId: jordan.id }, `/work-groups/${hardware.id}/members`, 'Save group lead');
  await api(`/work-groups/${hardware.id}/assignment`, { mode: 'round_robin', maxOpen: 1 });
  const escalation = await action(owner, 'Add support group', { name: 'Emergency Support' }, '/work-groups', 'Create group', 201);
  await action(owner, 'Designate a lead for Emergency Support', { userId: casey.id }, `/work-groups/${escalation.id}/members`, 'Save group lead');
  assert.equal(await requestStatus(jordan.page, '/ticket-workflow'), 403);
  assert.equal(await requestStatus(jordan.page, '/ticket-workflow/preview', {}), 403);
  assert.equal(await requestStatus(jordan.page, '/ticket-workflow/publish', {}), 403);

  const form = owner.getByRole('form', { name: 'Edit ticket workflow' });
  assert.equal(await form.getByLabel('Ticket category').inputValue(), 'hardware');
  assert.equal(await form.getByLabel('Ticket priority').inputValue(), 'P1');
  await form.getByLabel('Support group', { exact: true }).selectOption(hardware.id);
  await form.getByLabel('Sample priority').selectOption('P2');
  await submit(owner, '/ticket-workflow/preview', form.getByRole('button', { name: 'Preview rule' }), 200);
  await form.getByText('This sample does not match the rule.', { exact: true }).waitFor();
  await form.getByLabel('Sample priority').selectOption('P1');
  const control = await ticket('Laptop outage before publication');
  const beforePreview = await work(control.id);
  await submit(owner, '/ticket-workflow/preview', form.getByRole('button', { name: 'Preview rule' }), 200);
  await form.getByText('This sample would route to Hardware Support and send Jordan Lead a portal notice.', { exact: true }).waitFor();
  assert.equal((await api('/ticket-workflow')).current, null);
  assert.deepEqual(await work(control.id), beforePreview);
  assert.deepEqual(await assignments(control.id), []);
  assert.deepEqual(await notices(jordan), []);
  await classify(control.id, 'P1');
  assert.equal((await work(control.id)).group_id, null);
  assert.deepEqual(await notices(jordan), []);

  await submit(owner, '/ticket-workflow/publish', form.getByRole('button', { name: 'Publish version 1' }), 201);
  await owner.getByRole('heading', { name: 'Published version 1' }).waitFor();
  assert.equal(await requestStatus(owner, '/ticket-workflow/publish', {
    category: 'hardware', priority: 'P1', groupId: hardware.id, leadId: casey.id, expectedVersion: 1,
  }), 422, 'A lead from another group cannot receive the notice');
  assert.equal(await requestStatus(owner, '/ticket-workflow/publish', {
    category: 'hardware', priority: 'P1', groupId: hardware.id, leadId: jordan.id, expectedVersion: 0,
  }), 409, 'A stale editor cannot overwrite the published version');

  for (const [title, priority, category, extra] of [
    ['Planned laptop repair', 'P2', 'hardware', {}],
    ['Urgent VPN outage', 'P1', 'network', {}],
    ['Restricted laptop outage', 'P1', 'hardware', { sensitivity: 'restricted' }],
  ]) {
    const other = await ticket(title, extra);
    await classify(other.id, priority, category);
    assert.equal((await work(other.id)).group_id, null, title);
    assert.deepEqual(await assignments(other.id), []);
  }
  assert.deepEqual(await notices(jordan), []);

  const payroll = await api('/services', {
    name: 'Payroll service', ciType: 'business_service', description: 'Payroll', businessImpact: 'Payroll unavailable',
    provenance: 'observed', source: 'Service register', observedAt: new Date().toISOString(), freshnessMs: 86400000,
  });
  const payrollTicket = await ticket('Payroll hardware outage', { context: { serviceId: payroll.id } });
  assert.equal((await work(payrollTicket.id)).group_id, null);
  await api(`/work-routing/support-groups/${payroll.id}`, { groupId: escalation.id });
  await classify(payrollTicket.id, 'P1');
  assert.equal((await work(payrollTicket.id)).group_id, escalation.id, 'The configured service support group takes precedence');
  assert.deepEqual(await notices(jordan), []);
  assert.deepEqual(await notices(casey), []);

  const first = await ticket('Laptop outage under version one');
  const snapshot = await api(`/work/${first.id}/classification`);
  assert.equal((await work(first.id)).group_id, null);
  await owner.goto(base + `/app#/work/${first.id}`);
  const triage = owner.getByRole('region', { name: 'Classification and priority' });
  await triage.getByRole('button', { name: 'Override classification' }).click();
  const override = triage.getByRole('form', { name: 'Override classification' });
  await override.getByLabel('Ticket type').selectOption('incident');
  await override.getByLabel('Category', { exact: true }).selectOption('hardware');
  await override.getByLabel('Subcategory', { exact: true }).selectOption('laptop');
  await override.getByLabel('Impact', { exact: true }).selectOption('high');
  await override.getByLabel('Urgency', { exact: true }).selectOption('high');
  await override.getByLabel('Override reason').fill('Office hardware failure is blocking work.');
  const applied = await submit(owner, `/work/${first.id}/classification/override`, override.getByRole('button', { name: 'Save classification override' }), 200);
  assert.equal((await applied.json()).current.priority, 'P1');
  assert.equal(await requestStatus(owner, `/work/${first.id}/classification/override`, {
    ...(applied.request().postDataJSON()), revision: snapshot.revision, workRevision: snapshot.workRevision,
  }), 409);
  const firstWork = await work(first.id), firstHistory = await assignments(first.id), firstNotices = await notices(jordan);
  assert.equal(firstWork.group_id, hardware.id);
  assert.equal(firstWork.assignee_id, casey.id);
  assert.deepEqual(firstHistory.map(row => [row.actorId, row.to.groupId, row.to.assigneeId, row.method]),
    [['ticket-workflow:1', hardware.id, casey.id, 'round_robin']]);
  assert.deepEqual(firstNotices.map(row => row.workId), [first.id]);
  assert.deepEqual(await notices(casey), []);

  await jordan.page.getByRole('button', { name: 'Your workspace and account' }).click();
  await jordan.page.getByRole('link', { name: 'Notification preferences' }).click();
  const inbox = jordan.page.getByRole('region', { name: 'Your notification inbox' });
  const notice = inbox.getByRole('article').filter({
    has: jordan.page.getByRole('heading', { name: noticeTitle, exact: true }),
  });
  await notice.waitFor();
  assert.equal(await notice.count(), 1);
  await notice.getByRole('link', { name: 'Open ticket' }).click();
  await jordan.page.getByRole('heading', { name: firstWork.title, exact: true }).waitFor();

  await owner.goto(base + '/app#/ticket-workflow');
  await form.getByLabel('Support group', { exact: true }).selectOption(escalation.id);
  await submit(owner, '/ticket-workflow/publish', form.getByRole('button', { name: 'Publish version 2' }), 201);
  await owner.getByRole('heading', { name: 'Published version 2' }).waitFor();
  assert.deepEqual(await work(first.id), firstWork);
  assert.deepEqual(await assignments(first.id), firstHistory);
  assert.deepEqual(await notices(jordan), firstNotices);

  const second = await ticket('Laptop outage under version two');
  await classify(second.id, 'P1');
  assert.equal((await work(second.id)).group_id, escalation.id);
  assert.deepEqual((await assignments(second.id)).map(row => row.actorId), ['ticket-workflow:2']);
  await classify(first.id, 'P1');
  await classify(control.id, 'P1');
  assert.equal((await work(first.id)).group_id, hardware.id);
  assert.equal((await work(control.id)).group_id, null);
  assert.deepEqual(await assignments(first.id), firstHistory);
  assert.deepEqual(await notices(jordan), firstNotices);
  assert.deepEqual((await notices(casey)).map(row => row.workId), [second.id]);

  await api(`/work-groups/${escalation.id}/members`, { userId: casey.id, lead: false });
  const afterRevocation = await ticket('Laptop outage after lead revocation');
  await classify(afterRevocation.id, 'P1');
  assert.equal((await work(afterRevocation.id)).group_id, null);
  assert.deepEqual(await assignments(afterRevocation.id), []);
  assert.deepEqual(await notices(casey), [], 'A former lead cannot read workflow notices');
  assert.deepEqual(errors, []);
  console.log('PASS API-002 browser: owner group and lead setup, harmless preview, classification routes and notifies once, and later versions affect only new classifications.');
} finally {
  await browser.close();
}
