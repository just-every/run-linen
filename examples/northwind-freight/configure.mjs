import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export const profile = JSON.parse(await readFile(new URL('./profile.json', import.meta.url), 'utf8'));
const matches = (actual, expected) => Object.entries(expected).every(([key, value]) =>
  JSON.stringify(actual[key]) === JSON.stringify(value));

export async function configureNorthwind(api) {
  const { branding, field, sla } = profile;
  const [{ brand }, desk, serviceLevels] = await Promise.all([
    api('/branding'), api('/desk-settings'), api('/sla-policies'),
  ]);
  const existingField = desk.fields.find(item => item.name.toLowerCase() === field.name.toLowerCase());
  const policy = serviceLevels.items.find(item => item.departmentId === null && item.position === sla.position);
  if (brand && !matches(brand, branding)) throw Error('This workspace already has different portal branding.');
  if (existingField && !matches(existingField, field)) throw Error('This workspace already has a different Affected system field.');
  if (policy && !matches(policy, {
    name: sla.name, priority: sla.priority, category: null, requester_group_id: null, calendar_id: null,
    first_response_minutes: sla.firstResponseMinutes, next_response_minutes: sla.nextResponseMinutes,
    resolution_minutes: sla.resolutionMinutes, pause_on_json: JSON.stringify(sla.pauseOn),
  })) throw Error('Shared desk SLA position 1 is already occupied by a different policy.');

  if (!brand) await api('/branding', { ...branding, revision: 0 });
  const configuredField = existingField ?? await api('/desk-fields', field);
  const intake = await api('/desk-intake');
  if (!intake.fields.some(item => item.id === configuredField.id))
    await api(`/mcp-fields/${configuredField.id}/classification`, { nonpersonal: true });
  const configuredPolicy = policy ?? await api('/sla-policies', sla);
  return { fieldId: configuredField.id, policyId: configuredPolicy.id };
}

async function configureLocal(ready, open) {
  const base = new URL(ready), entry = new URL(open);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
      base.origin !== entry.origin || entry.pathname !== '/__dev/key')
    throw Error('Use a direct loopback rer dev launch from this checkout.');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(entry.href).catch(() => { throw Error('Could not open the local owner entry. Check that rer dev is running.'); });
    const requests = page.getByRole('heading', { name: 'Requests', exact: true });
    const setup = page.getByRole('heading', { name: 'Finish setup', exact: true });
    await setup.or(requests).waitFor().catch(() => { throw Error('The local owner entry did not open Linen.'); });
    if (await setup.isVisible()) {
      await page.getByLabel('I confirm this owner account is ready to use.').check();
      await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
    }
    await requests.waitFor();
    const api = (path, body) => page.evaluate(async ({ path, body }) => {
      const session = await fetch('/api/v1/session');
      if (!session.ok) throw Error('Local owner sign-in is required.');
      const { principal, csrfToken } = await session.json();
      if (!principal.roles.includes('owner')) throw Error('A workspace owner must apply the example.');
      const response = await fetch('/api/v1' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Linen-CSRF': csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw Error(`${path} returned HTTP ${response.status}`);
      return response.json();
    }, { path, body });
    await configureNorthwind(api);
    console.log(`Northwind Freight branding, intake and P1 SLA are configured at ${base.origin}/app.`);
  } finally {
    await browser.close();
  }
}

async function applyFromDevOutput() {
  let ready, open, applied = false;
  // Consume the owner entry in memory and keep draining output while dev is running.
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (applied) continue;
    ready ??= line.match(/^RER_READY (\S+)$/)?.[1];
    open ??= line.match(/^RER_OPEN (\S+)$/)?.[1];
    if (!ready || !open) continue;
    await configureLocal(ready, open);
    applied = true;
    open = undefined;
  }
  if (!applied) throw Error('RER stopped before a local owner entry was available. Check that rer dev starts successfully.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await applyFromDevOutput().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
