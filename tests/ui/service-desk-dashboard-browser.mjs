import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { apiFor, finishFirstRun, signIn } from './connected-helpers.mjs';
import { setupSql } from './setup-fixtures.mjs';

const { LINEN_TEST_URL: base, LINEN_TEST_STATE: state } = process.env;
if (!base || !state) throw Error('Run the dashboard browser journey through tests/ui/run.mjs with isolated state.');
const browser = await chromium.launch({
  headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/Denver' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
const password = 'synthetic-dashboard-browser-2026';
const sqlValue = value => value === null ? 'NULL' : "'" + value.replaceAll("'", "''") + "'";

try {
  await page.goto(base + '/app');
  await page.getByLabel('Your name').fill('Avery Bennett');
  await page.getByLabel('Workspace name').fill('Northstar Service Desk');
  await page.getByLabel('Work email').fill('dashboard-owner@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
  await finishFirstRun(page, base);
  const api = apiFor(page);
  const session = await api('/session');
  const agent = await api('/members', { name: 'Morgan Patel', email: 'dashboard-agent@example.test', password, roles: ['operator'] });
  await api('/members', { name: 'Casey Rivera', email: 'dashboard-reader@example.test', password, roles: ['auditor'] });
  await api('/members', { name: 'Riley Chen', email: 'dashboard-employee@example.test', password, roles: ['employee'] });
  const network = await api('/work-groups', { name: 'Network' });
  const hardware = await api('/work-groups', { name: 'Hardware' });
  await api(`/work-groups/${network.id}/members`, { userId: agent.id });
  const policy = await api('/sla-policies', {
    name: 'One hour resolution', position: 1, firstResponseMinutes: 15, nextResponseMinutes: 30, resolutionMinutes: 60,
  });

  async function create(title, team, assigneeId, sensitivity = 'normal') {
    const work = await api('/work', { title, body: title, kind: 'question', sensitivity, deduplicationKey: title });
    if (team) await api(`/work/${work.id}/group`, { groupId: team.id, revision: work.revision, assigneeId });
    return work.id;
  }
  const met = await create('VPN configuration corrected', network, agent.id);
  const breached = await create('Wi-Fi certificate expired', network, agent.id);
  const carryover = await create('Laptop pickup waiting', hardware, null);
  const pending = await create('New keyboard requested', hardware, null);
  const end = await create('Ticket at the exclusive boundary', null, null);
  const restricted = await create('Restricted investigation', null, null, 'restricted');
  async function command(id, command) {
    const { work } = await api(`/work/${id}`);
    await api(`/work/${id}/commands`, { revision: work.revision, command, reason: 'Dashboard test lifecycle' });
  }
  await command(met, 'close');
  await command(met, 'reopen');
  await command(breached, 'close');
  await command(carryover, 'close');
  // Give real ticket records and transitions fixed instants around the Los Angeles DST change.
  const tuples = [
    [met, '2026-03-08T08:00:00.000Z', '2026-03-08T08:06:00.000Z', null],
    [breached, '2026-03-08T09:00:00.000Z', '2026-03-08T09:18:00.000Z', '2026-03-08T11:00:00.000Z'],
    [carryover, '2026-03-08T07:59:59.999Z', null, '2026-03-09T09:00:00.000Z'],
    [pending, '2026-03-09T06:59:59.000Z', '2026-03-09T07:00:00.000Z', null],
    [end, '2026-03-09T07:00:00.000Z', null, null],
    [restricted, '2026-03-08T10:00:00.000Z', '2026-03-08T10:01:00.000Z', null],
  ];
  const sql = tuples.map(([id, created, response, closed]) => `
    UPDATE work_records SET created_at=${sqlValue(created)},response_at=${sqlValue(response)},closed_at=${sqlValue(closed)} WHERE id=${sqlValue(id)};
  `);
  const policyJson = JSON.stringify({ name: policy.name, resolutionMinutes: 60, pauseOn: [], hours: 'calendar' });
  for (const [id, created] of tuples.filter(([id]) => [met, breached, pending, restricted].includes(id))) {
    sql.push(`INSERT OR REPLACE INTO work_sla_clocks(workspace_id,work_id,policy_id,policy_revision,policy_json,bound_at)
      VALUES(${sqlValue(session.workspace.id)},${sqlValue(id)},${sqlValue(policy.id)},1,${sqlValue(policyJson)},${sqlValue(created)});`);
  }
  sql.push(`UPDATE audit_events SET created_at='2026-03-08T08:45:00.000Z'
    WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.after')='closed');`);
  sql.push(`UPDATE audit_events AS a SET created_at='2026-03-09T09:00:00.000Z',
    detail_json=json_set(detail_json, (SELECT '$.changes['||key||'].before' FROM json_each(a.detail_json,'$.changes')
    WHERE json_extract(value,'$.field')='closedAt'), '2026-03-08T08:45:00.000Z')
    WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.after')='open');`);
  for (const [id, closed] of [[breached, tuples[1][3]], [carryover, tuples[2][3]]]) {
    sql.push(`UPDATE audit_events SET created_at=${sqlValue(closed)} WHERE target=${sqlValue(id)} AND action='work.transitioned';`);
  }
  sql.push(`INSERT INTO work_records(id,workspace_id,requester_id,beneficiary_id,kind,title,created_at,updated_at,dedup_key)
    SELECT 'outside-dashboard','other-company',requester_id,beneficiary_id,kind,'Other company ticket',created_at,updated_at,'outside'
    FROM work_records WHERE id=${sqlValue(met)};`);
  await setupSql(sql.join('\n'), state);

  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  const dashboard = page.getByRole('region', { name: 'Service desk dashboard', exact: true });
  async function dates(root) {
    await root.getByLabel('From date').fill('2026-03-08');
    await root.getByLabel('Until date (exclusive)').fill('2026-03-09');
  }
  async function read(zone) {
    await dates(dashboard);
    await dashboard.getByLabel('Time zone', { exact: true }).selectOption(zone);
    const result = page.waitForResponse(response => response.url().includes('/reports/service-desk?') &&
      new URL(response.url()).searchParams.get('from') === '2026-03-08' &&
      new URL(response.url()).searchParams.get('timezone') === zone);
    await dashboard.getByRole('button', { name: 'Read service desk dashboard' }).click();
    const response = await result;
    assert.equal(response.status(), 200, await response.text());
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    return response.json();
  }
  const report = await read('America/Los_Angeles');
  assert.equal(report.range.start, '2026-03-08T08:00:00.000Z');
  assert.equal(report.range.end, '2026-03-09T07:00:00.000Z', 'The spring-forward day lasts 23 hours');
  assert.deepEqual(report.tickets.map(ticket => ticket.id).sort(), [met, breached, carryover, pending].sort());
  assert.deepEqual(report.totals, {
    volume: { value: 3, denominator: 3, missing: 0 },
    backlog: { value: 2, denominator: 2, missing: 0 },
    response: { value: 720000, denominator: 2, missing: 1 },
    sla: { value: 50, numerator: 1, denominator: 2, missing: 1 },
  });
  assert.deepEqual(report.teams.map(team => [team.name, team.metrics.volume.value, team.metrics.backlog.value]), [
    ['Hardware', 1, 2], ['Network', 2, 0],
  ]);

  function evidence(name, count, group = '') {
    return dashboard.getByRole('region', { name: `${name} tickets${group ? ` · ${group}` : ''} (${count})`, exact: true });
  }
  for (const [name, value, denominator, ids] of [
    ['Ticket volume', '3', '3 counted', [met, breached, pending]],
    ['Backlog', '2', '2 counted', [carryover, pending]],
    ['First-response time', '12.00 min', '2 answered · 1 without a response by the cutoff', [met, breached]],
    ['Resolution SLA attainment', '50%', '1 of 2 met · 1 without an evaluated outcome', [met, breached]],
  ]) {
    const tile = dashboard.getByRole('article', { name, exact: true });
    await tile.getByText(value, { exact: true }).waitFor();
    await tile.getByText(denominator, { exact: true }).waitFor();
    await tile.getByRole('button', { name: 'View tickets' }).click();
    const source = evidence(name, ids.length);
    await source.waitFor();
    const links = await source.getByRole('link').evaluateAll(items => items.map(link => link.getAttribute('href').split('/').at(-1)));
    assert.deepEqual(links.sort(), ids.sort());
    if (name === 'First-response time') {
      await source.getByText(/6\.00 min/).waitFor();
      await source.getByText(/18\.00 min/).waitFor();
    }
    if (name === 'Resolution SLA attainment') {
      await source.getByRole('listitem').filter({ hasText: 'VPN configuration corrected' }).getByText(/· Met/).waitFor();
      await source.getByRole('listitem').filter({ hasText: 'Wi-Fi certificate expired' }).getByText(/· Breached/).waitFor();
    }
  }
  await dashboard.getByRole('row', { name: /^Hardware/ }).getByText('2 counted', { exact: true }).waitFor();
  await dashboard.getByRole('button', { name: 'Hardware: Backlog, 2', exact: true }).click();
  await evidence('Backlog', 2, 'Hardware').getByRole('link', { name: 'Laptop pickup waiting' }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await dashboard.getByLabel('Break down by').selectOption('agents');
  await dashboard.getByRole('row', { name: /^Morgan Patel/ }).getByText('1 of 2 met · 0 without an evaluated outcome', { exact: true }).waitFor();
  await dashboard.getByRole('button', { name: 'Morgan Patel: Resolution SLA attainment, 50%', exact: true }).click();
  const agentEvidence = evidence('Resolution SLA attainment', 2, 'Morgan Patel');
  await agentEvidence.getByRole('link', { name: 'VPN configuration corrected' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await agentEvidence.getByRole('link', { name: 'VPN configuration corrected' }).click();
  await page.waitForURL(new RegExp('/work/' + met + '$'));
  await page.getByRole('heading', { name: 'VPN configuration corrected', exact: true }).waitFor();

  await page.goto(base + '/app#/reports');
  const utc = await read('UTC');
  assert.equal(utc.range.start, '2026-03-08T00:00:00.000Z');
  assert.deepEqual(utc.tickets.filter(ticket => ticket.opened).map(ticket => ticket.id).sort(), [carryover, met, breached].sort());
  assert.ok(!JSON.stringify(utc).includes(restricted));

  const path = '/api/v1/reports/service-desk?from=2026-03-08&until=2026-03-09';
  const status = (target, suffix) => target.evaluate(async url => (await fetch(url)).status, path + suffix);
  assert.equal(await status(page, '&timezone=Mars/Olympus'), 400);
  const reader = await browser.newContext();
  try {
    const readerPage = await reader.newPage();
    await signIn(readerPage, base, 'dashboard-reader@example.test', password);
    const { tickets } = await apiFor(readerPage)(path.replace('/api/v1', '') + '&timezone=America/Los_Angeles');
    assert.deepEqual(tickets.map(ticket => ticket.id).sort(), [met, breached, carryover, pending].sort());
    await readerPage.goto(base + '/app#/reports');
    const auditorDashboard = readerPage.getByRole('region', { name: 'Service desk dashboard', exact: true });
    await dates(auditorDashboard);
    await auditorDashboard.getByRole('button', { name: 'Read service desk dashboard' }).click();
    const volume = auditorDashboard.getByRole('article', { name: 'Ticket volume', exact: true });
    await volume.getByText('3 counted', { exact: true }).waitFor();
    await volume.getByRole('button', { name: 'View tickets' }).click();
    await auditorDashboard.getByRole('region', { name: 'Ticket volume tickets (3)', exact: true }).getByText(/VPN configuration corrected/).waitFor();
    assert.equal(await auditorDashboard.getByRole('link', { name: 'VPN configuration corrected' }).count(), 0);
    await reader.clearCookies();
    await readerPage.reload();
    await signIn(readerPage, base, 'dashboard-employee@example.test', password);
    assert.equal(await status(readerPage, '&timezone=UTC'), 403);
  } finally {
    await reader.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS REPORT-001 service desk dashboard: grouped totals and denominators, native ticket links, scope, and DST boundaries at desktop and mobile widths.');
} finally {
  await browser.close();
}
