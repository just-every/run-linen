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

export async function savedDeskJourney({ page, base, api }) {
  await page.goto(base + '/app#/imports');
  const review = page.getByRole('region', { name: 'Import saved tickets' });
  const root = 'tests/adoption/fixtures/freshservice/';
  await review.getByLabel('Source account slug').fill('studio-browser');
  const first = review.getByRole('group', { name: 'File 1', exact: true });
  await first.getByLabel('Saved file').setInputFiles(root + 'tickets.csv');
  await review.getByText('Add another file').click();
  const second = review.getByRole('group', { name: 'File 2', exact: true });
  await second.getByLabel('File contents').selectOption('conversations-json');
  await second.getByLabel('Saved file').setInputFiles(root + 'conversations-101.json');
  await second.getByLabel('Parent ticket ID').fill('101');
  await review.getByText('Add another file').click();
  const third = review.getByRole('group', { name: 'File 3', exact: true });
  await third.getByLabel('File contents').selectOption('attachment-file');
  await third.getByLabel('Saved file').setInputFiles({name:'diagnostic.txt',mimeType:'text/plain',buffer:Buffer.alloc(42, 65)});
  await third.getByLabel('Parent ticket ID').fill('101');
  await third.getByLabel('Attachment ID').fill('901');
  await third.getByLabel('Parent conversation ID', {exact:false}).fill('802');
  await review.getByRole('button', { name: 'Preview files' }).click();
  await review.getByText('2 source rows · 2 ticket records · 0 rejected').waitFor();
  await review.getByText('Source record 101', {exact:true}).click();
  await review.getByText('diagnostic.txt · private · SHA-256', {exact:false}).waitFor();
  const save = review.getByRole('button', {name:'Save reviewed Freshservice import'});
  assert.equal(await save.isDisabled(), true);
  await review.getByLabel('I accept these omissions').check();
  await save.click();
  await page.waitForURL('**/imports?source=freshservice&job=*');
  const resume = '**/api/v1/adoption/freshservice-imports/*/resume';
  let calls = 0;
  await page.route(resume, route => ++calls === 2 ? route.abort() : route.continue());
  await review.getByRole('button', {name:'Import reviewed tickets'}).click();
  await review.getByText(/could not reach the service/).waitFor();
  await page.unroute(resume);
  await review.getByRole('link', {name:'Return to saved imports'}).click();
  await review.getByText('Your Freshservice imports').click();
  await review.getByRole('link', {name:'studio-browser · applying · 1 of 2'}).click();
  await page.reload();
  await review.getByRole('button', {name:'Continue Freshservice import'}).click();
  await review.getByText(/Freshservice import complete/).waitFor();
  await review.getByRole('link', {name:'Open source ticket 101'}).click();
  const id = page.url().split('/').pop();
  const native = await api('/work/' + id);
  assert.equal(native.work.state,'paused');
  assert.ok(native.messages.some(m => m.visibility === 'private' && m.body.includes('PRIVATE diagnostic')));
  assert.ok(native.attachments.some(f => f.name === 'diagnostic.txt' && f.visibility === 'private' && f.size === 42));
  await page.getByRole('heading',{name:'Laptop, docking issue',exact:true}).waitFor();
  const incidentId = '12'.repeat(16);
  const incident = {sys_id:incidentId, number:'INC0102', short_description:'ServiceNow dock incident', description:'Thunderbolt dock lost power',
    caller_id:'34'.repeat(16), state:'2', priority:'2', sys_created_on:'2026-10-03 10:00:00', sys_updated_on:'2026-10-03 11:00:00'};
  const audit = {sys_id:'56'.repeat(16), tablename:'incident', documentkey:incidentId, fieldname:'priority', oldvalue:'3', newvalue:'2',
    user:'Morgan', sys_created_on:'2026-10-03 10:45:00'};
  const tableFile = (name, row) => ({name, mimeType:'application/json', buffer:Buffer.from(JSON.stringify({result:[row]}))});
  for (const item of [
    {source:'servicenow', label:'ServiceNow', files:[tableFile('incident.json',incident),tableFile('sys_audit.json',audit)], id:incidentId, title:incident.short_description},
    {source:'csv', label:'Ticket CSV', files:[{name:'request.csv', mimeType:'text/csv', buffer:Buffer.from(
      'id,subject,description,type,status,requester,created_at,updated_at\nR41,Denver printer,Printer is offline,incident,open,Pat,2026-10-01T01:00:00Z,2026-10-02T01:00:00Z\n')}], id:'R41', title:'Denver printer'},
    {source:'zendesk', label:'Zendesk', files:['tests/adoption/fixtures/zendesk/synthetic-linen-1.ndjson'], title:'Dock stops detecting external monitors'},
    {source:'servicedesk-plus', label:'ServiceDesk Plus Cloud', files:['tests/adoption/fixtures/servicedesk-plus/requests.csv'], id:'5101', title:'VPN says "denied", then reconnects'},
  ]) {
    await page.goto(base + '/app#/imports');
    await review.getByLabel('Source desk').selectOption(item.source);
    await review.getByLabel('Source account slug').fill('demo-import');
    await review.getByLabel('Saved file').setInputFiles(item.files[0]);
    if (item.source === 'servicenow') {
      await review.getByText('Add another file').click();
      await second.getByLabel('File contents').selectOption('audits-json');
      await second.getByLabel('Saved file').setInputFiles(item.files[1]);
    }
    if (item.source === 'servicedesk-plus') await review.getByLabel('This export uses UTC').check();
    await review.getByRole('button', {name:'Preview files'}).click();
    await review.getByRole('heading', {name:'Review ' + item.label + ' history'}).waitFor();
    await review.getByLabel('I accept these omissions').check();
    await review.getByRole('button', {name:'Save reviewed ' + item.label + ' import'}).click();
    await review.getByRole('button', {name:'Import reviewed tickets'}).click();
    await review.getByText(item.label + ' import complete.', {exact:false}).waitFor();
    const links = review.getByRole('list',{name:'Imported tickets'});
    await (item.id ? links.getByRole('link',{name:'Open source ticket ' + item.id,exact:true}) : links.getByRole('link').first()).click();
    await page.getByRole('heading',{name:item.title,exact:true}).waitFor();
    if (item.source === 'servicenow') {
      await page.getByRole('list',{name:'Ticket activity'}).getByText(/Morgan/).waitFor();
    }
  }
}
