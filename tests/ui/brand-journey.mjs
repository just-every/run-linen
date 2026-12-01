import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { apiFor, finishFirstRun, signIn, action, local } from './connected-helpers.mjs';
import { randomBytes } from 'node:crypto';
import { configureNorthwind, profile } from '../../examples/northwind-freight/configure.mjs';

// CHANNEL-004: the owner brands the portal; an employee sees the name, logo and colors and their own device, and is not offered another's.
export async function brandJourney({ browser, page, api, base, out, errors }) {
  const password = 'synthetic-Connected-browser-2026';
  const member = async (name, email) => ({ ...await api('/members', { name, email, password, roles: ['employee'] }), name, email });
  const eve = await member('Eve Marsh', 'eve.marsh@example.test'), otto = await member('Otto Vale', 'otto.vale@example.test');
  const person = await api('/people', { source: 'browser-hris', sourceId: eve.email, name: eve.name, effectiveAt: '2026-01-01T00:00:00Z', observedAt: new Date().toISOString() });
  await api(`/people/${person.id}/binding`, { expectedRevision: person.revision, memberId: eve.id });
  const asset = await api('/assets', { serial: 'SYNTHETIC-LINEN-9820', source: 'synthetic purchase', location: 'Denver stockroom', procured: true });
  let revision = 1;
  for (const [command, extra] of [['receive', {}], ['assign', { personId: person.id }], ['receive', { personId: person.id }]]) revision = (await api(`/assets/${asset.id}/commands`, { revision, command, evidence: 'synthetic receipt', ...extra })).revision;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('synthetic-linen-9821 logo bytes for the browser journey')]);
  // The owner sets the branding in the product.
  await page.goto(base + '/app#/connections');
  const form = page.locator('details[aria-label="Portal branding"]'); await form.locator('summary').click();
  await form.getByLabel('Portal name').fill('Acme Help');
  // A color too dark for the button text is refused with a reason, and nothing is saved.
  await form.getByLabel('Primary color').fill('#101010'); await form.getByLabel('Accent color').fill('#0b5cab');
  await form.getByRole('button', { name: 'Save branding' }).click();
  await form.getByText('The primary color is too dark', { exact: false }).waitFor();
  assert.equal((await api('/branding')).brand, null);
  await form.getByLabel('Primary color').fill('#ffcc00');
  await form.getByLabel('Logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
  const saved = page.waitForResponse(r => r.url().endsWith('/branding') && r.request().method() === 'POST'); await form.getByRole('button', { name: 'Save branding' }).click(); assert.equal((await saved).status(), 200);
  await form.getByText('Saved. Employees see the new branding', { exact: false }).waitFor();
  const logoUrl = (await api('/branding')).brand.logoUrl;
  const logo = await fetch(new URL(logoUrl, base)); // no cookies: mail clients fetch it
  assert.deepEqual([logo.status, logo.headers.get('content-type'), logo.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']); assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png);
  assert.equal((await fetch(base + '/api/v1/branding/not-a-workspace/logo')).status, 404);
  const contexts = [];
  try {
    for (const [width, who, label] of [[1440, eve, 'employee'], [390, eve, 'employee'], [390, otto, 'other']]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'UTC' }), p = await context.newPage(); contexts.push(context);
      p.on('pageerror', e => errors.push(String(e)));
      await signIn(p, base, who.email, password); await p.goto(base + '/app#/work'); await p.reload();
      await p.locator('header.topbar .brand').getByText('Acme Help', { exact: true }).waitFor();
      assert.equal(await p.locator('header.topbar img.brand-logo').getAttribute('src').then(s => new URL(s, base).pathname), new URL(logoUrl, base).pathname);
      assert.deepEqual(await p.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--marigold-bright').trim(), getComputedStyle(document.documentElement).getPropertyValue('--denim').trim()]), ['#ffcc00', '#0b5cab'], 'the colors reach the portal');
      if (who === eve) { await p.getByRole('region', { name: 'My devices' }).getByText('SYNTHETIC-LINEN-9820', { exact: false }).first().waitFor(); }
      else assert.equal(await p.getByRole('region', { name: 'My devices' }).count(), 0, 'nobody sees another employee\'s device');
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `CHANNEL-004 ${label} portal fits at ${width}`);
      process.env.LINEN_CAPTURE && await p.screenshot({ path: `${out}/CHANNEL-004-${label}-${width}.png`, fullPage: true });
    }
  } finally { for (const c of contexts) await c.close(); }
  console.log('PASS CHANNEL-004 native 1440: owner branding with a refused unreadable color, a public logo, the portal name, logo and colors for an employee, and my devices shown only to the device holder. Custom domain with managed TLS remains unbuilt.');
}

export async function portalLocalizationJourney({ browser, page, api, base }) {
  const owner = await api('/session');
  const englishName = 'Loaner monitor';
  const spanishName = 'Monitor de préstamo';
  const password = 'synthetic-Connected-browser-2026';
  const email = 'spanish-portal-employee@example.test';
  await api('/members', {name: 'Portal employee', email, password, roles: ['employee'], isPerson: true});

  await page.goto(base + '/app#/connections');
  const {id} = await action(page, 'Add catalog item', {
    name: englishName, kind: 'service', target: 'loaner-monitor', ownerId: owner.user.id,
  }, '/catalog', 'Save catalog item', 201);
  // Add translations to an existing item through the owner form, keeping the item and answer values.
  await page.getByText('Manage catalog forms', {exact: true}).click();
  const editor = page.locator('details').filter({has: page.locator('summary').getByText(englishName, {exact: true})})
    .filter({has: page.locator('form button').getByText('Save catalog form', {exact: true})}).last();
  await editor.locator(':scope > summary').click();
  await editor.getByLabel('Name in Spanish (optional)').fill(spanishName);
  await editor.getByRole('button', {name: 'Add question', exact: true}).click();
  await editor.getByLabel('Question label 1', {exact: true}).fill('Monitor size');
  await editor.getByLabel('Spanish question label 1 (optional)').fill('Tamaño del monitor');
  await editor.getByLabel('Answer type 1').selectOption('select');
  await editor.getByLabel('Choices 1').fill('24 inches\n27 inches');
  await editor.getByLabel('Spanish label for “24 inches” (optional)').fill('24 pulgadas');
  await editor.getByLabel('Required question 1').check();
  await editor.getByRole('button', {name: 'Add question', exact: true}).click();
  await editor.getByLabel('Question label 2', {exact: true}).fill('Include a cable');
  await editor.getByLabel('Spanish question label 2 (optional)').fill('¿Incluimos un cable?');
  await editor.getByLabel('Answer type 2').selectOption('checkbox');
  await editor.getByLabel('Required question 2').check();
  const editing = page.waitForResponse(r => r.url().endsWith('/catalog/' + id + '/form') && r.request().method() === 'POST');
  await editor.getByRole('button', {name: 'Save catalog form', exact: true}).click();
  assert.equal((await editing).status(), 200);
  const item = (await api('/catalog')).items.find(item => item.id === id);
  const [sizeQuestion, cableQuestion] = item.form.fields;

  await page.goto(base + '/app#/knowledge');
  const reviewed = {scope: 'employees', expiresAt: local(86400000), review: true};
  await action(page, 'Publish reviewed knowledge', {
    ...reviewed, title: 'Return a loaner monitor', body: 'Return the monitor to the service desk.',
  }, '/knowledge', 'Save', 201);
  const translatedArticle = await action(page, 'Publish reviewed knowledge', {
    ...reviewed, title: 'Connect a loaner monitor', body: 'Connect the display cable.',
    titleEsUS: 'Conectar el monitor de préstamo', bodyEsUS: 'Conecta el cable de video.',
  }, '/knowledge', 'Save', 201);
  await api('/knowledge', {
    ...translatedArticle, scope: 'employees', expiresAt: new Date(Date.now() + 2 * 86400000).toISOString(), review: true,
    title: 'Connect a loaner monitor', body: 'Connect the display cable.',
  });
  await api('/knowledge', {
    title: 'Internal monitor codes', body: 'Internal guide for operators.', scope: 'operators', review: true,
    titleEsUS: 'Códigos internos', bodyEsUS: 'Guía interna del equipo de servicio.',
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  });

  const context = await browser.newContext({viewport: {width: 390, height: 844}});
  try {
    const employee = await context.newPage();
    const employeeApi = apiFor(employee);
    await signIn(employee, base, email, password);
    await employee.getByRole('button', {name: englishName, exact: true}).waitFor();
    await employee.getByRole('button', {name: 'Your workspace and account'}).click();
    await employee.getByRole('link', {name: 'Portal language', exact: true}).click();
    const preference = employee.getByRole('combobox', {name: 'Portal language'});
    assert.equal(await preference.inputValue(), 'en-US');
    await preference.selectOption({label: 'Español (Estados Unidos)'});
    await employee.getByRole('button', {name: 'Save language'}).click();
    await employee.getByRole('status').getByText('Se guardó el idioma del portal.').waitFor();

    await employee.reload();
    const savedPreference = employee.getByRole('combobox', {name: 'Idioma del portal'});
    await savedPreference.waitFor();
    assert.equal(await savedPreference.inputValue(), 'es-US');
    assert.equal((await api('/session-status')).session.portalLocale, 'en-US', 'the owner in the same company keeps their own preference');

    await employee.getByRole('link', {name: /^Solicitudes/}).click();
    const catalog = employee.getByRole('region', {name: 'Servicios por departamento'});
    await catalog.getByRole('button', {name: spanishName, exact: true}).click();
    const start = catalog.getByRole('form', {name: 'Iniciar solicitud de servicio'});
    await start.getByLabel('¿Qué necesitas?').fill('Necesito un monitor prestado.');
    const creating = employee.waitForResponse(r => r.url().endsWith('/api/v1/work') && r.request().method() === 'POST');
    await start.getByRole('button', {name: 'Continuar al formulario de servicio'}).click();
    const created = await creating;
    assert.equal(created.status(), 201);
    const {id: workId} = await created.json();
    const form = employee.locator('details[data-action-path$="/fulfilment"]');
    const service = form.getByRole('combobox', {name: 'Servicio', exact: true});
    await service.waitFor();
    assert.equal(await service.inputValue(), id);
    const choice = form.getByLabel('Tamaño del monitor');
    await choice.selectOption({label: '24 pulgadas'});
    assert.equal(await choice.inputValue(), '24 inches');
    await form.getByLabel('¿Incluimos un cable?').selectOption({label: 'No'});
    await form.getByLabel('¿Para qué lo necesitas?').fill('Para trabajar mientras reparan mi monitor.');
    await form.getByRole('button', {name: 'Guardar', exact: true}).click();
    const submitted = employee.getByRole('region', {name: 'Formularios del catálogo enviados'});
    await submitted.getByRole('heading', {name: spanishName, exact: true}).waitFor();
    await submitted.getByText('No', {exact: true}).waitFor();
    const {catalogSnapshot} = (await employeeApi('/work/' + workId + '/catalog-requests')).items[0];
    assert.equal(catalogSnapshot.catalogId, id);
    assert.equal(catalogSnapshot.revision, item.revision);
    assert.equal(catalogSnapshot.name, englishName);
    assert.deepEqual(catalogSnapshot.answers, {[sizeQuestion.id]: '24 inches', [cableQuestion.id]: false});

    await employee.getByRole('link', {name: 'Base de conocimientos', exact: true}).click();
    const fallback = employee.locator('article').filter({has: employee.getByRole('heading', {name: 'Return a loaner monitor'})});
    await fallback.getByText('Return the monitor to the service desk.', {exact: true}).waitFor();
    assert.equal(await fallback.getByRole('heading').evaluate(el => el.closest('[lang]').lang), 'en-US');
    await fallback.getByRole('status').getByText(/aún no está disponible en español/).waitFor();
    const translated = employee.locator('article').filter({has: employee.getByRole('heading', {name: 'Conectar el monitor de préstamo'})});
    await translated.getByText('Conecta el cable de video.', {exact: true}).waitFor();
    assert.equal(await translated.getByRole('heading').evaluate(el => el.closest('[lang]').lang), 'es-US');
    assert.equal(await translated.getByRole('status').count(), 0);
    assert.equal(await employee.getByRole('heading', {name: 'Códigos internos'}).count(), 0);
    await employee.getByRole('searchbox', {name: 'Buscar artículos revisados'}).fill('cable de video');
    await employee.getByRole('button', {name: 'Buscar', exact: true}).click();
    await fallback.waitFor({state: 'detached'});
    await translated.getByRole('heading', {name: 'Conectar el monitor de préstamo'}).waitFor();

    await employee.getByRole('button', {name: 'Tu espacio de trabajo y tu cuenta'}).click();
    await employee.getByRole('link', {name: 'Idioma del portal', exact: true}).click();
    await savedPreference.selectOption('en-US');
    await employee.getByRole('button', {name: 'Guardar idioma'}).click();
    await employee.getByRole('status').getByText('Portal language saved.').waitFor();
    await employee.reload();
    assert.equal(await preference.inputValue(), 'en-US');
  } finally {
    await context.close();
  }
  console.log('PASS L10N-001 mobile employee locale reload, catalog ID and answer preservation, and reviewed knowledge in Spanish with an English fallback');
}

async function northwindJourney() {
  const base = process.env.LINEN_TEST_URL;
  if (!base) throw Error('Run through tests/ui/run.mjs tests/ui/brand-journey.mjs');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LINEN_CHROMIUM_EXECUTABLE });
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
}

if (import.meta.main && process.argv[2] === 'northwind') await northwindJourney();
