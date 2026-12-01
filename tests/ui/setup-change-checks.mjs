import assert from 'node:assert/strict';
import { setupSql } from './setup-fixtures.mjs';
export async function runChangeChecks({ page, api, base, checks }) {
  const service = await api('/services', { name: 'Orders service', description: 'Order workflow', businessImpact: 'Sales interrupted', source: 'isolated test fixture', observedAt: new Date().toISOString() });
  assert.equal(service.status, 201);
  const monitor = await api('/monitors', { name: 'Orders HTTPS check', serviceId: service.body.id, connectionId: 'setup-monitor', freshnessMs: 60000, cohorts: ['sales'] });
  assert.equal(monitor.status, 201);
  await page.goto(base + '/app#/changes');
  await page.getByText('Add change', { exact: true }).click();
  const form=page.locator('details').filter({has:page.getByText('Add change',{exact:true})});
  await form.getByLabel('Intended change').fill('Release order repair');
  await form.getByLabel('Affected service', { exact: false }).selectOption({ label: 'Orders service' });
  await form.getByRole('checkbox', { name: 'Orders HTTPS check', exact: true }).check();
  assert.equal(await form.getByLabel('Observation window (seconds)').inputValue(), '86400');
  await form.getByLabel('Risk and uncertainty').fill('Canary first');
  await form.getByLabel('Impact on the business').fill('Restore order entry');
  await form.getByLabel('Window starts').fill(new Date(Date.now() - 60000).toISOString().slice(0,16));
  await form.getByLabel('Window ends').fill(new Date(Date.now() + 3600000).toISOString().slice(0,16));
  await form.getByLabel('Affected cohorts').fill('sales');
  await form.getByLabel('Canary cohorts').fill('sales');
  await form.getByLabel('Service beneficiary scope').fill('sales');
  await form.getByLabel('Release to deploy').fill('release-2');
  await form.getByLabel('Release to restore').fill('release-1');
  await form.getByLabel('Deployment connection').selectOption({ label: 'Owned release runner' });
  await form.getByLabel('Deployment target').selectOption('orders');
  await form.getByLabel('Workflow verifier').selectOption({ label: 'Independent work check' });
  assert.equal(await form.getByLabel('Exact versioned implementation').count(), 0);
  await page.getByRole('button', { name: 'Save change draft' }).click();
  await page.getByRole('heading', { name: 'Release order repair' }).waitFor();
  const changes = (await api('/changes')).body.items;
  const change = changes.find(c => c.data.title === 'Release order repair');
  assert.equal(change.data.state, 'draft'); assert.deepEqual(change.data.authorizations, []);
  assert.deepEqual(change.data.monitorIds, [monitor.body.id]);
  assert.equal(change.data.observationWindowMs, 86400000);
  for (const impl of [change.data.implementation, change.data.compensation]) {
    assert.equal(impl.connectionId, 'setup-deploy'); assert.equal(impl.connectionRevision, 5);
    assert.equal(impl.verifierConnectionId, 'setup-probe'); assert.equal(impl.verifierConnectionRevision, 4);
  }
  assert.deepEqual(change.data.implementation.payload, { release: 'release-2' });
  assert.deepEqual(change.data.compensation.payload, { release: 'release-1' });
  const template = await api('/change-templates', {
    ...change.data, title: 'Watched order template', dependencies: [change.id], observationWindowMs: 90000,
    implementationPlan: 'Apply the release', testPlan: 'Verify the health window', backoutPlan: 'Restore the prior release', active: true,
  });
  assert.equal(template.status, 201);
  await page.goto(base + '/app#/changes');
  await page.getByText('Standard change templates', { exact: true }).click();
  const editTemplate = page.getByText('Edit template Watched order template', { exact: true });
  await editTemplate.click();
  const templateForm = editTemplate.locator('..').locator('form');
  assert.equal(await templateForm.getByLabel('Affected service').inputValue(), service.body.id);
  const savedCheck = templateForm.getByRole('checkbox', { name: 'Orders HTTPS check', exact: true });
  await savedCheck.waitFor();
  assert.equal(await savedCheck.isChecked(), true);
  assert.equal(await templateForm.getByLabel('Observation window (seconds)').inputValue(), '90');
  await templateForm.getByLabel('Observation window (seconds)').fill('120');
  const savedTemplate = page.waitForResponse(response => response.url().endsWith('/change-templates/' + template.body.id) && response.request().method() === 'PATCH');
  await templateForm.getByRole('button', { name: 'Save template version' }).click();
  const savedResponse = await savedTemplate;
  assert.equal(savedResponse.status(), 200, await savedResponse.text());
  const saved = await savedResponse.json();
  assert.deepEqual(saved.data.monitorIds, [monitor.body.id]);
  assert.deepEqual(saved.data.dependencies, [change.id]);
  assert.equal(saved.data.observationWindowMs, 120000);
  await setupSql("UPDATE connections SET revision=revision+1 WHERE id IN ('setup-deploy','setup-probe');");
  await page.goto(base + '/app#/changes/' + change.id); await page.reload();
  await page.getByRole('heading', { name: 'Release order repair' }).waitFor();
  const same = (await api('/changes/' + change.id)).body;
  assert.deepEqual(same.data.implementation, change.data.implementation);
  assert.deepEqual(same.data.compensation, change.data.compensation);
  checks.push('Named new change saves watching checks, the 24-hour default and real deployment/verifier revision pins; template edits keep the checks and dependencies; viewing after connection drift never repins implementation or compensation');
}
