import assert from 'node:assert/strict';
import { action, apiFor, local, signIn } from './connected-helpers.mjs';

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
