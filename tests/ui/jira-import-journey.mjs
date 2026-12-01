import assert from 'node:assert/strict';

export async function jiraImportJourney({ page, base }) {
  await page.goto(base + '/app#/imports');
  const importer = page.getByRole('region', { name: 'Import Jira Service Management history' });
  await importer.getByLabel('Jira site slug').fill('synthetic-linen');
  await importer.getByLabel('Saved Jira JSON files').setInputFiles([
    'tests/adoption/fixtures/jira/issues.json',
    'tests/adoption/fixtures/jira/HELP-41-comments.json',
  ]);
  await importer.getByRole('button', { name: 'Preview Jira import' }).click();
  await importer.getByRole('heading', { name: 'Jira import preview' }).waitFor();
  assert.equal(await importer.getByRole('button', { name: 'Import paused Jira history' }).isDisabled(), true);
  await importer.getByText('HELP-41', { exact: true }).click();
  await importer.getByText('comment 2004 · Missing or conflicting public/private visibility').waitFor();
  await importer.getByRole('checkbox', { name: 'I accept the listed omissions.' }).check();
  let advances = 0;
  const resumePath = '**/api/v1/adoption/jira-imports/*/resume';
  await page.route(resumePath, route => ++advances === 2 ? route.abort() : route.continue());
  await importer.getByRole('button', { name: 'Import paused Jira history' }).click();
  await importer.getByText('Jira import applying · 1 of 2 issues processed').waitFor();
  await importer.getByText(/could not reach the service/).waitFor();
  await page.unroute(resumePath);
  await page.reload();
  await importer.getByRole('heading', { name: 'Unfinished Jira imports' }).waitFor();
  await importer.getByRole('button', { name: 'Resume Jira import' }).click();
  await importer.getByText('Jira import completed · 2 of 2 issues processed').waitFor();
  await importer.getByRole('link', { name: 'HELP-41', exact: true }).waitFor();
  await page.reload();
  await importer.getByRole('button', { name: 'View last completed Jira import' }).click();
  await importer.getByRole('link', { name: 'HELP-41', exact: true }).click();
  await page.getByText('Jira HELP-41', { exact: true }).waitFor();
  await page.getByText('Imported Jira history is paused.', { exact: true }).waitFor();
  const history = page.getByRole('list', { name: 'Ticket activity' });
  const internal = history.getByRole('listitem').filter({ hasText: 'Internal diagnostic details.' });
  await internal.getByText('Private service note').waitFor();
  await internal.getByText(/Casey Technician/).waitFor();
  await history.getByRole('listitem').filter({ hasText: 'Internal follow-up present only in the Jira issue.' }).getByText('Private service note').waitFor();
  const reply = history.getByRole('listitem').filter({ hasText: 'A spare display is available.' });
  await reply.getByText(/Jordan Reporter/).waitFor();
  assert.equal(await reply.getByText('Private service note').count(), 0);
  assert.equal(await history.getByText('Conflicting visibility content.').count(), 0);
  console.log('PASS owner browser Jira saved-file preview, acceptance, and ticket history');
}
