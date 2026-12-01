import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import profile from '../../examples/northwind-freight/profile.json' with { type: 'json' };
import { apiFor, finishFirstRun, signIn } from './connected-helpers.mjs';

const base = process.env.LINEN_TEST_URL;
if (!base) throw new Error('Run through node tests/ui/run.mjs tests/ui/northwind-freight.mjs');

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const password = 'synthetic-Northwind-browser-2026';
const employeeEmail = 'driver@northwind.example.test';
const title = 'Cab tablet cannot sync proof of delivery';
const terminal = profile.branding.intakeLocation.options[1];

try {
  const owner = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await owner.goto(base + '/app');
  await owner.getByLabel('Your name').fill('Morgan Hale');
  await owner.getByLabel('Workspace name').fill('Linen');
  await owner.getByLabel('Work email').fill('owner@northwind.example.test');
  await owner.getByLabel('Password').fill(password);
  await owner.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await finishFirstRun(owner, base);
  const api = apiFor(owner);
  assert.equal((await api('/branding')).brand, null);
  assert.equal(await owner.getByLabel('Terminal (optional)').count(), 0);

  await api('/members', { name: 'Alex Rivera', email: employeeEmail, password, roles: ['employee'] });
  const group = await api('/work-groups', profile.group);
  const rule = await api('/work-routing/rules', { ...profile.routingRule, groupId: group.id });
  assert.equal(rule.groupId, group.id);

  await owner.goto(base + '/app#/connections');
  const branding = owner.getByLabel('Portal branding');
  await branding.locator('summary').click();
  await branding.getByLabel('Portal name').fill(profile.branding.portalName);
  await branding.getByLabel('Primary color').fill(profile.branding.primaryColor);
  await branding.getByLabel('Accent color').fill(profile.branding.accentColor);
  await branding.getByLabel('New request prompt').fill(profile.branding.requestPrompt);
  await branding.getByLabel('Location field label').fill(profile.branding.intakeLocation.label);
  await branding.getByLabel('Location choices (one per line)').fill(profile.branding.intakeLocation.options.join('\n'));
  await branding.getByRole('button', { name: 'Save branding' }).click();
  await branding.getByText('Saved. Employees see the new branding', { exact: false }).waitFor();

  const driver = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await signIn(driver, base, employeeEmail, password);
  await driver.goto(base + '/app#/work');
  await driver.locator('header.topbar .brand').getByText(profile.branding.portalName).waitFor();
  assert.equal(await driver.evaluate(() => getComputedStyle(document.documentElement)
    .getPropertyValue('--marigold-bright').trim()), profile.branding.primaryColor);
  await driver.getByLabel(profile.branding.requestPrompt).fill(title);
  await driver.getByLabel('Terminal (optional)').selectOption(terminal);
  await driver.reload();
  assert.equal(await driver.getByLabel('Terminal (optional)').inputValue(), terminal, 'draft retains the selected terminal');
  const sent = driver.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/work' &&
    response.request().method() === 'POST');
  await driver.getByRole('button', { name: 'Send message', exact: true }).click();
  const response = await sent;
  assert.equal(response.status(), 201);
  const ticket = await response.json();
  assert.equal(JSON.parse(ticket.context_json).location, terminal);

  const listed = (await api('/work')).items.find(item => item.id === ticket.id);
  assert.equal(JSON.parse(listed.context_json).location, terminal);
  assert.equal(listed.group_name, profile.group.name);
  assert.equal(listed.assignee_id, null);
  await owner.goto(base + '/app#/work');
  await owner.getByRole('table', { name: 'Your conversations' }).getByRole('row')
    .filter({ hasText: title }).getByText(terminal, { exact: false }).waitFor();

  const searchBox = owner.getByRole('searchbox', { name: 'Search workspace' });
  await searchBox.fill(terminal);
  await searchBox.press('Enter');
  await owner.getByRole('link', { name: title, exact: true }).waitFor();
  const search = await api('/search?type=ticket&q=' + encodeURIComponent(terminal));
  assert.deepEqual(search.items.map(item => item.id), [ticket.id]);

  const report = await api('/reports/custom', profile.report);
  await owner.goto(base + '/app#/reports');
  const result = owner.getByRole('article', { name: 'Saved report result' });
  await owner.getByLabel('Saved report').selectOption(report.id);
  const downloaded = owner.waitForEvent('download');
  await result.getByRole('link', { name: 'Export CSV' }).click();
  const chunks = [];
  for await (const chunk of await (await downloaded).createReadStream()) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString('utf8'),
    `"id","title","location","state"\r\n"${ticket.id}","${title}","${terminal}","open"\r\n`);
  console.log('PASS Northwind Freight employee intake, terminal draft and queue, default dispatch routing, agent search and CSV download');
} finally {
  await browser.close();
}
