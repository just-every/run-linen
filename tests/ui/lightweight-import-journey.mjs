import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { captureJourney } from './viewport-evidence.mjs';

/** Real authenticated import routes followed by the native ticket, people and stock screens. */
export async function lightweightImportJourney({page,api,base,out}) {
  const original=page.viewportSize(),csv=(name,text)=>({name,base64:Buffer.from(text).toString('base64')});
  const at='2026-10-01T09:00:00Z',later='2026-10-01T10:30:00Z';
  const input={account:'synthetic-linen-browser',files:[{...csv('tickets.csv',`id,subject,description,type,status,requester,created_at,updated_at\nsynthetic-linen-1,Replace the Denver meeting-room dock,The two external monitors remain dark after reconnecting.,incident,open,synthetic-linen-1,${at},${later}\n`),format:'tickets-csv'}]};
  const bytes=await readFile('tests/adoption/fixtures/zendesk/synthetic-linen-1.ndjson');
  const zendesk={account:'synthetic-linen-browser',files:[{name:'tickets.ndjson',format:'tickets-json',base64:bytes.toString('base64')}]};
  const imported=[];
  for(const [path,data]of [['/adoption/csv-imports/tickets',input],['/adoption/zendesk-imports',zendesk]]) {
    const review=await api(path+'/dry-run',{input:data}),job=await api(path,{input:data,reviewedFingerprint:review.fingerprint,operationKey:'synthetic-linen-browser-'+(path.includes('zendesk')?'zendesk':'csv'),acceptOmissions:true});
    for(let i=0;i<6;i++){const result=await api(`${path}/${job.id}/resume`,{});if(result.state==='completed')break;assert.ok(i<5,JSON.stringify(result));}
    imported.push({id:review.records[0].targets[0].id,source:path.includes('zendesk')?'zendesk':'csv'});
  }
  const people={account:'synthetic-linen-browser',file:csv('people.csv',`id,name,effective_at,observed_at\nsynthetic-linen-1,Avery Morgan,${at},${later}\n`)};
  const reviewed=await api('/adoption/csv-imports/people/dry-run',people);
  const created=await api('/adoption/csv-imports/people',{...people,reviewedFingerprint:reviewed.fingerprint,acceptOmissions:true});
  assert.equal(created.created,1);
  const assetInput={file:csv('assets.csv','Asset Tag,Serial,Location,Status\nDEN-204,synthetic-linen-204,Denver stockroom,Ready to Deploy\n')};
  const assetReview=await api('/adoption/csv-imports/assets/dry-run',assetInput);
  const asset=await api('/adoption/csv-imports/assets',{...assetInput,reviewedFingerprint:assetReview.fingerprint,acceptOmissions:true});
  const jiraBytes = await readFile('tests/adoption/fixtures/jira/Jira.csv');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/app#/imports');
  const jira = page.getByRole('region', { name: 'Jira Service Management import' });
  await jira.getByLabel('Jira site slug').fill('northwind-browser');
  await jira.getByLabel('Jira CSV').setInputFiles({ name: 'Jira.csv', mimeType: 'text/csv', buffer: jiraBytes });
  await jira.getByRole('button', { name: 'Review Jira CSV' }).click();
  await jira.getByText('13 tickets from 14 rows. Duplicate rows in this file: 1.').waitFor();
  await jira.getByText('What stays out of Linen’s ticket fields').click();
  await jira.getByText('The CSV does not establish comment visibility.', { exact: false }).waitFor();
  await fit('jira-review', 390);
  await jira.getByRole('checkbox', { name: 'I accept the listed omissions' }).check();
  await jira.getByRole('button', { name: 'Save reviewed import' }).click();
  await page.waitForURL('**/app#/imports?jiraJob=*');
  await page.reload();
  await jira.getByRole('button', { name: 'Import reviewed tickets' }).click();
  await jira.getByText('Jira import complete.', { exact: false }).waitFor({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await jira.getByRole('link', { name: 'Download original Jira CSV' }).click();
  assert.deepEqual(await readFile(await (await download).path()), jiraBytes);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await fit('jira-completed', 1440);
  for(const width of [1440]) {
    await page.setViewportSize({width,height:width===1440?1000:844});
    for(const item of imported){
      await page.goto(base+'/app#/work/'+item.id);
      await page.getByRole('heading',{name:item.source==='csv'?'Replace the Denver meeting-room dock':'Dock stops detecting external monitors',exact:true}).waitFor();
      if(item.source==='zendesk')await page.getByText('PRIVATE diagnosis: firmware investigation is pending.',{exact:false}).first().waitFor();
      await fit('ticket-'+item.source,width);
    }
    await page.goto(base+'/app#/lifecycle');
    await page.getByText('Record an authoritative HR change',{exact:true}).click();
    const choose=page.locator('details[data-action-path="/lifecycle"] select[name="personId"]');await choose.selectOption(created.people[0].id);assert.match(await choose.locator('option:checked').innerText(),/Avery Morgan/);
    await fit('people',width);
    await page.goto(base+'/app#/assets/'+asset.assets[0].id);await page.getByRole('heading',{name:'synthetic-linen-204',exact:true}).waitFor();
    await page.getByText('Serial-level custody history',{exact:true}).click();await page.getByRole('list',{name:'Asset activity',exact:true}).waitFor();
    await fit('stock-custody',width);
  }
  await page.setViewportSize(original);
  async function fit(name,width){
    await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${name} fits ${width}`);
    await captureJourney(page,{path:`${out}/MIGRATE-004-${name}-${width}.png`,fullPage:true});
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/MIGRATE-004-${name}-${width}-viewport.png`});
  }
  console.log('PASS Jira CSV browser upload, review, resume after reload and exact original download at 390 and 1440');
  console.log('PASS MIGRATE-004 native CSV/Zendesk historical tickets, imported unbound person, stock and custody at 1440');
}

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
