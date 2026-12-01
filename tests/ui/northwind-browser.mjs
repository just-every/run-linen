import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { configureNorthwind, profile } from '../../examples/northwind-freight/configure.mjs';
import { apiFor, signIn } from './connected-helpers.mjs';

const base = process.env.LINEN_TEST_URL;
if (!base) throw Error('Run through tests/ui/run.mjs tests/ui/northwind-browser.mjs');
const browser = await chromium.launch({ headless: true });
const title = 'The screen froze at the first stop';
const terminal = 'ELD tablet';
const password = randomBytes(24).toString('hex');

try {
  const owner = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await owner.goto(base + '/app');
  // The isolated UI runner has no native owner-claim configuration.
  await owner.getByLabel('Your name').fill('Casey West');
  await owner.getByLabel('Workspace name').fill('Northwind Freight');
  await owner.getByLabel('Work email').fill('owner@northwindfreight.example');
  await owner.getByLabel('Password', { exact: true }).fill(password);
  await owner.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await owner.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
  const api = apiFor(owner);
  const legacy = await api('/work', { title: 'Prior ticket', body: 'A ticket predating the profile.', deduplicationKey: 'northwind-prior' });
  const config = await configureNorthwind(api);
  assert.deepEqual(await configureNorthwind(api), config);
  const { fieldId } = config, column = 'custom:' + fieldId;
  const driverEmail = 'driver@northwindfreight.example';
  await api('/members', { name: 'Alex Reed', email: driverEmail, password, roles: ['employee'] });
  const driver = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await signIn(driver, base, driverEmail, password);
  await driver.locator('header.topbar .brand').getByText(profile.branding.portalName, { exact: true }).waitFor();
  assert.deepEqual(await driver.evaluate(() => ['--marigold-bright', '--denim']
    .map(property => getComputedStyle(document.documentElement).getPropertyValue(property).trim())),
  [profile.branding.primaryColor, profile.branding.accentColor]);

  const employeeApi = apiFor(driver);
  assert.ok((await employeeApi('/desk-intake')).fields.some(field => field.id === fieldId));
  const entry = { title, body: title, deduplicationKey: 'northwind-replay' };
  await assert.rejects(employeeApi('/work', { ...entry, fieldValues: { [fieldId]: 'Unconfigured' } }), /intake_field_value/);
  await assert.rejects(employeeApi('/desk-fields', profile.field), /forbidden/);
  const attempt = { ...entry, title: 'A separate request', fieldValues: { [fieldId]: 'Dispatch board' } };
  const original = await employeeApi('/work', attempt);
  await api(`/work/${original.id}/fields`, { fieldId, value: 'Fuel card terminal' });
  assert.equal((await employeeApi('/work', attempt)).id, original.id);
  await assert.rejects(employeeApi('/work', { ...attempt, fieldValues: { [fieldId]: terminal } }), /idempotency_conflict/);
  const afterRetry = await employeeApi(`/work/${original.id}/desk`);
  assert.equal(afterRetry.fields.find(field => field.id === fieldId).value, 'Fuel card terminal');

  await driver.goto(base + '/app#/work');
  await driver.getByLabel('What would make work easier?').fill(title);
  await driver.getByLabel('Affected system (optional)', { exact: true }).selectOption(terminal);
  await driver.reload();
  await driver.waitForFunction(choice => document.querySelector('select[aria-label="Affected system (optional)"]')?.value === choice, terminal);
  assert.equal(await driver.getByLabel('What would make work easier?').inputValue(), title);
  assert.ok(await driver.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await driver.getByRole('button', { name: 'Send message', exact: true }).click();
  await driver.waitForURL(/#\/work\/[^/]+$/);
  const ticketId = new URL(driver.url()).hash.split('/').at(-1);
  const { items } = await employeeApi('/work');
  assert.deepEqual(items.find(ticket => ticket.id === ticketId).intakeValues, [{ id: fieldId, name: profile.field.name, value: terminal }]);
  assert.ok(!items.some(ticket => ticket.id === legacy.id));
  const created = (await api(`/work/${ticketId}/activity`)).items.find(event => event.action === 'created');
  assert.ok(created.changes.some(change => change.fieldId === fieldId && change.before === null && change.after === terminal));
  assert.ok((await employeeApi(`/work/${ticketId}/activity`)).items.every(event => event.kind === 'message'));
  await driver.goto(base + '/app#/work');
  await driver.getByRole('row').filter({ hasText: title }).getByText('Affected system: ELD tablet', { exact: true }).waitFor();

  await owner.goto(base + '/app#/search?q=ELD%20tablet&type=ticket');
  await owner.getByRole('link', { name: title, exact: true }).waitFor();
  const classification = await api(`/work/${ticketId}/classification`);
  await api(`/work/${ticketId}/classification/override`, {
    revision: classification.revision, workRevision: classification.workRevision,
    type: 'incident', category: 'hardware', subcategory: 'other', impact: 'high',
    urgency: 'high', priority: 'P1', reason: 'Dispatch confirmed that the driver could not continue.',
  });
  const sla = await api(`/work/${ticketId}/sla`);
  const { work } = await api(`/work/${ticketId}`);
  assert.equal(sla.policy.name, profile.sla.name);
  assert.equal(Date.parse(sla.firstResponse.dueAt) - Date.parse(work.created_at), 30 * 60_000);
  const { revision } = work;
  await api(`/work/${ticketId}/commands`, { revision, command: 'pause', reason: 'Vendor is replacing the unit.', waitingOn: 'vendor' });
  assert.equal((await api(`/work/${ticketId}/sla`)).pauses[0].stopsClock, false);

  const restricted = await api('/work', {
    title: 'Restricted desk request', body: 'A limited conversation.', kind: 'question',
    sensitivity: 'restricted', deduplicationKey: 'northwind-restricted', fieldValues: { [fieldId]: terminal },
  });
  const definition = { source: 'tickets', columns: ['id', column] };
  const preview = await api('/reports/preview', definition);
  assert.equal(preview.rows.find(row => row.id === ticketId)[column], terminal);
  assert.equal(preview.rows.find(row => row.id === legacy.id)[column], null);
  assert.ok(!preview.rows.some(row => row.id === restricted.id));
  const filtered = await api('/reports/preview', { ...definition, filters: { [column]: terminal }, groupBy: column });
  assert.deepEqual(filtered.rows, [{ [column]: terminal, count: 1 }]);
  await assert.rejects(api('/reports/preview', { ...definition, filters: { [column]: 'Unconfigured' } }), /report_filters/);
  const savedFilter = await api('/reports/custom', { name: 'Dispatch only', definition: filtered.definition });
  await assert.rejects(employeeApi('/reports/preview', definition), /forbidden/);

  await owner.goto(base + '/app#/reports');
  const reports = owner.getByRole('region', { name: 'Custom reports', exact: true });
  await reports.getByText('Build a custom report', { exact: true }).click();
  const builder = reports.getByRole('form', { name: 'Report builder', exact: true });
  await builder.getByRole('checkbox', { name: profile.field.name, exact: true }).check();
  await builder.getByRole('button', { name: 'Preview report', exact: true }).click();
  await reports.getByRole('columnheader', { name: profile.field.name, exact: true }).waitFor();
  const save = reports.getByRole('form', { name: 'Save custom report', exact: true });
  await save.getByLabel('Report name').fill('Dispatch support by system');
  await save.getByRole('button', { name: 'Save report', exact: true }).click();
  const saved = reports.getByRole('article', { name: 'Saved report result' });
  for (const format of ['CSV', 'XLSX']) {
    const path = await saved.getByRole('link', { name: `Export ${format}`, exact: true }).getAttribute('href');
    const response = await owner.request.get(new URL(path, base).href);
    assert.equal(response.status(), 200);
    const bytes = await response.body();
    assert.ok(bytes.includes(Buffer.from(profile.field.name)));
    assert.ok(bytes.includes(Buffer.from(terminal)));
    assert.ok(!bytes.includes(Buffer.from(restricted.id)));
  }

  await api(`/mcp-fields/${fieldId}/classification`, { nonpersonal: false });
  assert.equal((await api('/desk-intake')).fields.length, 0);
  assert.equal((await api('/search?q=ELD%20tablet&type=ticket')).total, 0);
  assert.ok(!(await employeeApi('/work')).items.find(ticket => ticket.id === ticketId).intakeValues);
  assert.equal((await employeeApi('/work', attempt)).id, original.id);
  await assert.rejects(employeeApi('/work', { ...attempt, deduplicationKey: 'withdrawn-option' }), /intake_field_value/);
  assert.deepEqual((await api('/reports/custom')).items.find(report => report.id === savedFilter.id).definition.filters, {});
  await assert.rejects(api(`/reports/custom/${savedFilter.id}`), /report_columns/);
  await assert.rejects(api('/reports/preview', definition), /report_columns/);
  assert.equal((await api(`/work/${ticketId}/desk`)).fields.find(field => field.id === fieldId).value, terminal);
  console.log('PASS Northwind Freight: employee intake, draft, queue, scoped search, P1 SLA, CSV/XLSX, retries and withdrawal');
} finally {
  await browser.close();
}
