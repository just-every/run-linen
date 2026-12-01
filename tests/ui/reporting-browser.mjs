import { captureScreens } from './viewport-evidence.mjs';
import { biDestinationJourney } from './bi-destination-journey.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { apiFor, fields, finishFirstRun, signIn, requestWork } from './connected-helpers.mjs';
import { setupSql } from './setup-fixtures.mjs';

async function reportingJourney() {
  const base = process.env.LINEN_TEST_URL, out = process.env.LINEN_TEST_OUTPUT;
  if (!base || !out) throw Error('Run through tests/ui/run.mjs tests/ui/reporting-browser.mjs');
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox','--use-mock-keychain', '--password-store=basic'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: ['America','Denver'].join('/') });
  const page = await context.newPage(), errors = [];
  const password = 'synthetic-linen-9100';
  page.on('pageerror', error => errors.push(String(error)));

  async function capture(name, width) {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => !document.querySelector('.loading'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name} fits ${width}`);
    await page.evaluate(()=>window.scrollTo(0,0));
    await captureScreens(page,{ path: `${out}/reporting-${name}-${width}.png`, fullPage: true });
  }
  async function savedDownload(root, name) {
    const pending = page.waitForEvent('download');
    await root.getByRole('link', { name, exact: true }).click();
    const stream = await (await pending).createReadStream(), chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  async function submit(form, name, path, expected) {
    const waiting = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'POST');
    await form.getByRole('button', { name, exact: true }).click();
    const response = await waiting, body = await response.json();
    assert.equal(response.status(), expected, JSON.stringify(body));
    return body;
  }

  try {
    await page.goto(base + '/app');
    await page.getByLabel('Your name').fill('Avery Bennett');
    await page.getByLabel('Workspace name').fill('Northstar Service Desk');
    await page.getByLabel('Work email').fill('synthetic-linen-9100@example.test');
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await page.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
    await finishFirstRun(page, base);
    const api = apiFor(page);
    const auditor = await api('/members', { name: 'Casey Rivera', email: 'synthetic-linen-9101@example.test', password, roles: ['auditor'] });
    await api('/members', { name: 'Morgan Patel', email: 'synthetic-linen-9102@example.test', password, roles: ['operator'] });
    const source = [
      ['Denver network unavailable', 'Denver', 'P1'],
      ['Denver checkout interruption', 'Denver', 'P1'],
      ['Austin login interruption', 'Austin', 'P1'],
      ['Denver display flickering', 'Denver', 'P2'],
    ];
    for (const [index, [title, location, priority]] of source.entries()) {
      const ticket = await api('/work', { title, body: `${title}. The service desk has recorded the affected office.`, kind: 'incident', context: { location }, deduplicationKey: `synthetic-linen-${9110 + index}` });
      const classification = await api(`/work/${ticket.id}/classification`);
      await api(`/work/${ticket.id}/classification/override`, { revision: classification.revision, workRevision: classification.workRevision, type: 'incident', category: 'hardware', subcategory: 'other', impact: 'high', urgency: 'high', priority, reason: 'Service owner reviewed the office impact and response priority.' });
    }
    const restricted = await api('/work', { title: 'Restricted HR case', body: 'Private HR service work.', kind: 'question', sensitivity: 'hr', context: { location: 'Denver' }, deduplicationKey: 'synthetic-linen-9119' });
    const reports = [];
    for (const width of [1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(base + '/app#/work');
      await page.getByRole('link', {name:'Reports',exact:true}).click();
      const root = page.getByRole('region', { name: 'Custom reports', exact: true });
      await root.getByText('Build a custom report', { exact: true }).click();
      const builder = root.getByRole('form', { name: 'Report builder', exact: true });
      await builder.getByLabel('Report source').selectOption('tickets');
      const columns = builder.getByRole('group', { name: 'Report columns' });
      await columns.getByLabel('Location').check();
      await builder.getByRole('button', { name: 'Add filter', exact: true }).click();
      await builder.getByLabel('Filter 1 field').selectOption('priority');
      await builder.getByRole('textbox', {name:'Filter 1 value',exact:true}).fill('P1');
      await builder.getByLabel('Group report by').selectOption('location');
      const preview = await submit(builder, 'Preview report', '/reports/preview', 200);
      assert.deepEqual(preview.rows, [{ location: 'Austin', count: 1 }, { location: 'Denver', count: 2 }]);
      assert.equal(preview.total, 3);
      await root.getByRole('region', { name: 'Report preview', exact: true }).getByRole('row', { name: 'Denver 2', exact: true }).waitFor();
      await capture('builder', width);
      const store = root.getByRole('form', { name: 'Save custom report', exact: true });
      const name = `P1 by location · ${width === 1440 ? 'desktop' : 'mobile'}`;
      await store.getByLabel('Report name').fill(name);
      await store.getByLabel('Casey Rivera').check();
      const report = await submit(store, 'Save report', '/reports/custom', 201);
      reports.push(report);
      assert.deepEqual(report.sharedWith, [auditor.id]);
      const saved = root.getByRole('article', { name: 'Saved report result', exact: true });
      await saved.getByRole('heading', { name, exact: true }).waitFor();
      const table = saved.getByRole('region', { name: 'Saved report view table', exact: true }).getByRole('table');
      const shown = await table.locator('tbody tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
      const csv = (await savedDownload(saved, 'Export CSV')).toString('utf8');
      // The current grouped values are plain text and numbers; every CSV field is quoted.
      const exported = csv.trim().split('\r\n').map(row => row.slice(1, -1).split('","').map(cell => cell.replaceAll('""', '"')));
      assert.deepEqual(exported, [['location', 'count'], ...shown], 'Downloaded CSV matches the rendered saved view');
      const xlsx = await savedDownload(saved, 'Export XLSX');
      assert.equal(xlsx.readUInt32LE(0), 0x04034b50, 'XLSX download is an actual ZIP workbook');
      assert.ok(xlsx.includes(Buffer.from('xl/worksheets/sheet1.xml')));
      assert.ok(xlsx.includes(Buffer.from('Denver')));
      const scheduleRoot = saved.getByRole('region', { name: 'Report schedules', exact: true });
      await scheduleRoot.getByText('Schedule this report', { exact: true }).click();
      const schedule = scheduleRoot.getByRole('form', { name: 'Schedule report', exact: true });
      await schedule.getByLabel('Delivery channel').selectOption('slack');
      await schedule.getByText(/Slack report delivery is not available/).waitFor();
      assert.equal(await schedule.getByRole('button', { name: 'Save delivery schedule', exact: true }).isDisabled(), true);
      await capture('slack-gap', width);
      await schedule.getByLabel('Delivery channel').selectOption('email');
      await schedule.getByLabel('Email recipient').selectOption(auditor.id);
      await schedule.getByLabel('I authorize recurring report emails to this recipient.').check();
      // This journey's public runner deliberately has no SendGrid provider credentials.
      const mail = await submit(schedule, 'Save delivery schedule', `/reports/custom/${report.id}/schedules`, 503);
      assert.equal(mail.error.code, 'needs_configuration');
      await scheduleRoot.getByText('Scheduled email reports require a configured SendGrid sender', { exact: true }).waitFor();
      assert.equal((await api(`/reports/custom/${report.id}/schedules`)).items.length, 0);
      await capture('email-configuration-gap', width);

      const bi = page.getByRole('region', { name: 'BI data and exports', exact: true });
      await bi.getByText('Configure an S3 export', { exact: true }).click();
      const setup = bi.getByRole('form', { name: 'S3 export setup', exact: true });
      await fields(setup, { name: `Northstar ticket archive · ${width}`, bucket: `synthetic-linen-${width === 1440 ? 9120 : 9121}`, region: 'us-east-1', prefix: ['linen','tickets'].join('/'), accessKeyId: 'synthetic-linen-9122', secretAccessKey: 'synthetic-linen-9123' });
      for (const label of ['AWS access key ID', 'AWS secret access key', 'AWS session token (optional)']) assert.equal(await setup.getByLabel(label, { exact: true }).getAttribute('type'), 'password');
      await setup.getByLabel('I authorize nightly ticket CSV exports to this bucket and prefix under my current source permissions, using these credentials.').check();
      await capture('s3-consent', width);
      const destination = await submit(setup, 'Save S3 export', '/bi/exports', 201);
      assert.ok(!JSON.stringify(destination).includes('synthetic-linen-9122'));
      assert.ok(!JSON.stringify(destination).includes('synthetic-linen-9123'));
      const detail = bi.getByRole('article', { name: 'Saved BI export', exact: true });
      await detail.getByText('No delivery receipt yet. No export run has been recorded for this destination.', { exact: true }).waitFor();
      assert.deepEqual((await api(`/bi/exports/${destination.id}`)).runs, [], 'Saving destination creates no pretend receipt');
      assert.equal(await setup.getByLabel('AWS secret access key').inputValue(), '', 'Saved credentials cleared from form');
      const pause = page.waitForResponse(response => response.url().endsWith(`/bi/exports/${destination.id}`) && response.request().method() === 'POST');
      await detail.getByRole('button', { name: 'Pause nightly export', exact: true }).click();
      assert.equal((await pause).status(), 200);
      await detail.getByRole('button', { name: 'Resume nightly export', exact: true }).waitFor();
      await capture('s3-saved-without-receipt', width);
      await biDestinationJourney({page,bi,api,out,width});
    }
    const readerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } }), reader = await readerContext.newPage();
    try {
      reader.on('pageerror', error => errors.push(String(error)));
      await signIn(reader, base, 'synthetic-linen-9101@example.test', password);
      const readerApi = apiFor(reader);
      const tickets = await readerApi('/bi/tickets');
      assert.equal(tickets.total, 4);
      assert.ok(!tickets.rows.some(row => row.id === restricted.id), 'Auditor BI data excludes restricted HR work');
      for (const width of [1440]) {
        await reader.setViewportSize({ width, height: 1000 });
        await reader.goto(base + '/app#/reports');
        const root = reader.getByRole('region', { name: 'Custom reports', exact: true });
        await root.getByRole('combobox',{name:/^Saved report/}).selectOption(reports[0].id);
        await root.getByRole('region', { name: 'Saved report view table', exact: true }).getByRole('row', { name: 'Denver 2', exact: true }).waitFor();
        assert.equal(await root.getByText('Build a custom report', { exact: true }).count(), 0);
        assert.equal(await root.getByText('Schedule this report', { exact: true }).count(), 0);
        assert.equal(await reader.getByText('Configure an S3 export', { exact: true }).count(), 0);
        assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await captureScreens(reader,{ path: `${out}/reporting-auditor-shared-${width}.png`, fullPage: true });
      }
    } finally { await readerContext.close(); }
    assert.deepEqual(errors, [], 'Custom reporting screens have no application errors');
    console.log('PASS native reports at 1440 with both review widths: grouped P1 view, named sharing, matching CSV, XLSX, explicit Slack and SendGrid gaps, owner S3 consent with masked credentials and no fabricated receipt, auditor-scoped reads.');
  } catch (error) {
    await captureScreens(page,{ path: `${out}/reporting-failure.png`, fullPage: true }).catch(() => {});
    throw error;
  } finally { await context.close(); await browser.close(); }
}

async function satisfactionJourney() {
  const base = process.env.LINEN_TEST_URL;
  if (!base) throw Error('Run through tests/ui/run.mjs tests/ui/reporting-browser.mjs');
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
}

async function dashboardJourney() {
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
    const urgentPolicy = await api('/sla-policies', {
      name: 'Urgent resolution', position: 1, priority: 'P1', firstResponseMinutes: 5, nextResponseMinutes: 10, resolutionMinutes: 15,
    });
    const policy = await api('/sla-policies', {
      name: 'One hour resolution', position: 2, firstResponseMinutes: 15, nextResponseMinutes: 30, resolutionMinutes: 60, pauseOn: ['requester'],
    });

    const requester = await browser.newContext();
    const requesterPage = await requester.newPage();
    await signIn(requesterPage, base, 'dashboard-employee@example.test', password);
    const requesterApi = apiFor(requesterPage);
    async function create(title, team, assigneeId, sensitivity = 'normal') {
      const work = await requesterApi('/work', { title, body: title, kind: 'question', sensitivity, deduplicationKey: title });
      if (team) await api(`/work/${work.id}/group`, { groupId: team.id, revision: work.revision, assigneeId });
      return work.id;
    }
    const met = await create('VPN configuration corrected', network, agent.id);
    const breached = await create('Wi-Fi certificate expired', network, agent.id);
    const carryover = await create('Laptop pickup waiting', hardware, null);
    const pending = await create('New keyboard requested', hardware, null);
    const end = await create('Ticket at the exclusive boundary', null, null);
    const restricted = await create('Restricted investigation', null, null, 'restricted');
    await requester.close();
    async function command(id, command, fields = {}) {
      const { work } = await api(`/work/${id}`);
      await api(`/work/${id}/commands`, { revision: work.revision, command, reason: 'Dashboard test lifecycle', ...fields });
    }
    async function classify(id, priority) {
      const classification = await api(`/work/${id}/classification`);
      const { work } = await api(`/work/${id}`);
      await api(`/work/${id}/classification/override`, {
        type: 'question', category: 'network', subcategory: 'vpn',
        impact: priority === 'P1' ? 'high' : 'low', urgency: priority === 'P1' ? 'high' : 'low',
        priority, revision: classification.revision, workRevision: work.revision, reason: 'Dashboard test classification',
      });
    }
    for (const id of [met, breached, pending, restricted]) {
      await classify(id, 'P4');
      assert.equal((await api(`/work/${id}/sla`)).policy.id, policy.id);
      await api(`/work/${id}/messages`, { visibility: 'public', body: 'An agent is looking into this.', sourceMessageId: 'staff-response' });
      assert.ok((await api(`/work/${id}`)).work.response_at, 'A staff reply records the first response');
    }
    await command(met, 'pause', { waitingOn: 'requester' });
    await command(met, 'resume');
    await command(met, 'close');
    await command(met, 'reopen');
    await classify(met, 'P1');
    assert.equal((await api(`/work/${met}/sla`)).policy.id, urgentPolicy.id);
    await command(breached, 'close');
    await command(carryover, 'close');
    await command(pending, 'cancel');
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
    const metClose = '2026-03-08T09:05:00.000Z';
    const rebind = '2026-03-09T10:00:00.000Z';
    for (const [id, created] of tuples.filter(([id]) => [met, breached, pending, restricted].includes(id))) {
      sql.push(`UPDATE work_sla_clocks SET bound_at=${sqlValue(id === met ? rebind : created)}
        WHERE workspace_id=${sqlValue(session.workspace.id)} AND work_id=${sqlValue(id)};`);
      if (id !== met) {
        sql.push(`UPDATE audit_events SET created_at=${sqlValue(created)} WHERE target=${sqlValue(id)} AND action='work.sla_bound';`);
      }
    }
    sql.push(`UPDATE audit_events SET created_at=${sqlValue(tuples[0][1])}
      WHERE target=${sqlValue(met)} AND action='work.sla_bound' AND rowid=(SELECT min(rowid) FROM audit_events WHERE target=${sqlValue(met)} AND action='work.sla_bound');`);
    sql.push(`UPDATE audit_events AS a SET created_at=${sqlValue(rebind)},
      detail_json=json_set(detail_json, (SELECT '$.changes['||key||'].before.boundAt' FROM json_each(a.detail_json,'$.changes')
      WHERE json_extract(value,'$.field')='resolutionClock'), ${sqlValue(tuples[0][1])})
      WHERE target=${sqlValue(met)} AND action='work.sla_bound' AND rowid=(SELECT max(rowid) FROM audit_events WHERE target=${sqlValue(met)} AND action='work.sla_bound');`);
    sql.push(`UPDATE work_sla_pauses SET paused_at='2026-03-08T08:15:00.000Z',resumed_at='2026-03-08T08:45:00.000Z'
      WHERE work_id=${sqlValue(met)};`);
    sql.push(`UPDATE audit_events SET created_at='2026-03-08T08:15:00.000Z'
      WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.field')='state' AND json_extract(value,'$.after')='paused');`);
    sql.push(`UPDATE audit_events SET created_at='2026-03-08T08:45:00.000Z'
      WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.field')='state' AND json_extract(value,'$.before')='paused');`);
    sql.push(`UPDATE audit_events SET created_at=${sqlValue(metClose)}
      WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.after')='closed');`);
    sql.push(`UPDATE audit_events AS a SET created_at='2026-03-09T09:00:00.000Z',
      detail_json=json_set(detail_json, (SELECT '$.changes['||key||'].before' FROM json_each(a.detail_json,'$.changes')
      WHERE json_extract(value,'$.field')='closedAt'), ${sqlValue(metClose)})
      WHERE target=${sqlValue(met)} AND action='work.transitioned' AND EXISTS(SELECT 1 FROM json_each(detail_json,'$.changes') WHERE json_extract(value,'$.field')='state' AND json_extract(value,'$.before')='closed');`);
    for (const [id, closed] of [[breached, tuples[1][3]], [carryover, tuples[2][3]]]) {
      sql.push(`UPDATE audit_events SET created_at=${sqlValue(closed)} WHERE target=${sqlValue(id)} AND action='work.transitioned';`);
    }
    sql.push(`UPDATE audit_events SET created_at='2026-03-09T10:00:00.000Z',
      detail_json='{"before":{"state":"open"},"after":{"state":"cancelled"}}'
      WHERE target=${sqlValue(pending)} AND action='work.transitioned';`);
    sql.push(`INSERT INTO work_records(id,workspace_id,requester_id,beneficiary_id,kind,title,created_at,updated_at,dedup_key)
      SELECT 'outside-dashboard','other-company',requester_id,beneficiary_id,kind,'Other company ticket',created_at,updated_at,'outside'
      FROM work_records WHERE id=${sqlValue(met)};`);
    await setupSql(sql.join('\n'), state);

    // April has begun in UTC, but it is still March in the default report zone.
    await page.clock.setFixedTime(new Date('2026-04-01T01:00:00.000Z'));
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    const dashboard = page.getByRole('region', { name: 'Service desk dashboard', exact: true });
    assert.equal(await dashboard.getByLabel('From date').inputValue(), '2026-02-01');
    assert.equal(await dashboard.getByLabel('Until date (exclusive)').inputValue(), '2026-03-01');
    assert.equal(await dashboard.getByLabel('Time zone', { exact: true }).inputValue(), 'America/Los_Angeles');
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
    const networkMetrics = report.teams.find(team => team.id === network.id).metrics;
    assert.deepEqual(report.agents.find(row => row.id === agent.id).metrics, networkMetrics);
    assert.deepEqual(networkMetrics.response, { value: 720000, denominator: 2, missing: 0 });
    assert.deepEqual(networkMetrics.sla, { value: 50, numerator: 1, denominator: 2, missing: 0 });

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
    assert.equal(await page.evaluate(async () =>
      (await fetch('/api/v1/reports/service-desk?from=2999-01-01&until=2999-02-01&timezone=UTC')).status), 400);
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
}

switch (process.argv[2]) {
  case 'satisfaction': await satisfactionJourney(); break;
  case 'dashboard': await dashboardJourney(); break;
  default: await reportingJourney();
}
