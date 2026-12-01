import { captureScreens } from './viewport-evidence.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { apiFor, action, finishFirstRun, signIn } from './connected-helpers.mjs';

async function notificationJourney() {
  const base=process.env.LINEN_TEST_URL,out=process.env.LINEN_TEST_OUTPUT,password='synthetic-linen-1';
  if(!base)throw Error('Use tests/ui/run.mjs tests/ui/notification-browser.mjs');
  await mkdir(out,{recursive:true});
  let debugPage;
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});
  try {
   const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
   debugPage=page;page.on('pageerror',e=>errors.push(String(e)));
   await page.goto(base+'/app');await page.getByLabel('Your name').fill('Avery Morgan');await page.getByLabel('Workspace name').fill('Northstar Studio');await page.getByLabel('Work email').fill('avery@northstar.example');await page.getByLabel('Password',{exact:true}).fill(password);await page.getByRole('button',{name:'Create workspace'}).click();await page.getByRole('heading',{name:'Requests',exact:true}).waitFor();await finishFirstRun(page,base);
   const api=apiFor(page);const employee=await api('/members',{name:'Jordan Employee',email:'jordan@northstar.example',password,roles:['employee']});
   const employeeContext=await browser.newContext(),ep=await employeeContext.newPage();await signIn(ep,base,'jordan@northstar.example',password);const employeeApi=apiFor(ep);
  const agent=await api('/members',{name:'Casey Agent',email:'casey@northstar.example',password,roles:['operator']});
  const agentContext=await browser.newContext(),ap=await agentContext.newPage();await signIn(ap,base,'casey@northstar.example',password);
  const department=await api('/departments',{name:'Facilities',kind:'facilities'});
  await api(`/departments/${department.id}/members`,{revision:department.revision,userId:agent.id,active:true});
  assert.deepEqual((await api('/notification-config')).rules,[]);
  const first=await employeeApi('/work',{title:'Repair the meeting room lock',body:'The door does not latch.',departmentId:department.id,deduplicationKey:'first-ticket'});
  const ticketPath=`/work/${first.id}`;
  const assigned=await api(ticketPath+'/commands',{revision:first.revision,command:'assign',assigneeId:agent.id,reason:'Facilities owns door repairs'});
  await employeeApi(ticketPath+'/messages',{body:'This affects the second floor.',sourceMessageId:'first-reply'});
  const waiting=await api(ticketPath+'/commands',{revision:assigned.revision,command:'pause',waitingOn:'requester',reason:'Please confirm the room number'});
  await api(ticketPath+'/commands',{revision:waiting.revision,command:'close',reason:'Facilities replaced the latch'});
  await ep.setViewportSize({width:390,height:844});
  await ep.getByRole('button',{name:'Your workspace and account'}).click();
  await ep.getByRole('link',{name:'Notification preferences',exact:true}).click();
  const requesterInbox=ep.getByRole('region',{name:'Your notification inbox'});
  await requesterInbox.getByText(`We received your request. Your ticket reference is ${first.id}.`,{exact:true}).waitFor();
  await requesterInbox.getByRole('heading',{name:'Ticket waiting on you',exact:true}).waitFor();
  const resolution=requesterInbox.getByRole('article').filter({has:ep.getByRole('heading',{name:'Ticket resolved',exact:true})});
  await resolution.getByRole('link',{name:'Open ticket'}).click();
  await ep.waitForURL(base+'/app#'+ticketPath);
  await ep.getByRole('button',{name:'Still not working?',exact:true}).waitFor();
  await ap.goto(base+'/app#/preferences');
  const agentInbox=ap.getByRole('region',{name:'Your notification inbox'});
  await agentInbox.getByRole('heading',{name:'Ticket assigned',exact:true}).waitFor();
  await agentInbox.getByRole('heading',{name:'Requester replied',exact:true}).waitFor();
  const currentDepartment=(await api('/departments/admin')).items.find(item=>item.id===department.id);
  await api(`/departments/${department.id}/members`,{revision:currentDepartment.revision,userId:agent.id,active:false});
  await ap.reload();
  await agentInbox.getByText('No notifications to show.',{exact:true}).waitFor();
  await agentContext.close();

   for(const width of [1440]){
    await page.setViewportSize({width,height:1000});await ep.setViewportSize({width,height:1000});
    await page.goto(base+'/app#/work');await page.getByRole('link',{name:'Settings',exact:true}).click();await page.getByRole('link',{name:'Delivery & notifications',exact:true}).click();
    await page.getByRole('heading',{name:'Rules, templates & preferences'}).waitFor();
    const created=await action(page,'New notification template',{name:`Resolved ${width}`,language:'en-US',subject:'Resolution {{ticket.number}}',body:'Your request is complete, {{requester.first_name}}.',reason:'Use a clear personal resolution notice'},'/notification-templates','Save notification template',201);
    await page.getByLabel('Edit an existing template').selectOption(created.id);
    const edited=await action(page,'Edit notification template',{name:`Resolved ${width}`,language:'en-US',subject:'Resolved {{ticket.number}}',body:'All set, {{requester.first_name}}: {{ticket.title}}.',reason:'Include the request title and the first name'},'/notification-templates','Save notification template',201);
    await page.getByLabel('Rule recipient type').selectOption('person');
    await action(page,'Add a notification rule',{name:`Resolved requester ${width}`,event:'ticket.resolved',priority:'',departmentId:'',groupId:'',recipient:employee.id,templateId:edited.id,channel:'portal',mandatory:false,enabled:true,consent:true,reason:'Notify the named current requester on resolution'},'/notification-rules','Save notification rule',201);
    const work=await employeeApi('/work',{title:`Denver monitor restored ${width}`,body:'The display is working again after the replacement cable.',deduplicationKey:`notify-${width}`});
    await action(page,'Notification branding',{logoUrl:'',primaryColor:'#23483b',textColor:'#17251d',senderConnectionId:'',consent:true,reason:'Use Northstar colors in reviewed notifications'},'/notification-branding','Save notification branding');
    await action(page,'Preview with a ticket',{workId:work.id},`/notification-templates/${edited.id}/preview`,'Preview template');
    await page.getByRole('region',{name:'Branded message preview'}).getByText(`All set, Jordan: Denver monitor restored ${width}.`,{exact:true}).waitFor();
    assert.equal(await page.getByRole('region',{name:'Branded message preview'}).evaluate(e=>getComputedStyle(e).borderLeftColor),'rgb(35, 72, 59)');
    await api(`/work/${work.id}/commands`,{revision:work.revision,command:'close',reason:'Requester confirmed a working display'});
    await page.getByText('Notification change history',{exact:true}).click();
    await page.locator('details.evidence p').filter({hasText:'Include the request title and the first name'}).first().waitFor();
    await page.getByRole('heading',{name:'Before',exact:true}).first().waitFor();await page.getByRole('heading',{name:'After',exact:true}).first().waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));await captureScreens(page,{path:`${out}/notification-rules-${width}.png`,fullPage:true});
    await page.getByRole('heading',{name:'Before',exact:true}).first().scrollIntoViewIfNeeded();await captureScreens(page,{path:`${out}/notification-audit-${width}.png`,fullPage:false});
    await ep.goto(base+'/app#/work');await ep.getByRole('button',{name:'Your workspace and account'}).click();await ep.getByRole('link',{name:'Notification preferences',exact:true}).click();await ep.getByRole('heading',{name:'Your notifications',exact:true,level:1}).waitFor();
    await ep.getByRole('region',{name:'Your notification inbox'}).getByText(`All set, Jordan: Denver monitor restored ${width}.`,{exact:true}).waitFor();
    await action(ep,'Your notification preferences',{event:'ticket.public_update',channel:'portal',enabled:false},'/notification-preferences','Save preference');
    await ep.locator('p').filter({hasText:/Ticket.public update.*Opted out/i}).waitFor();
    // Mandatory preference refusal stays visible in the native form.
    const pref=ep.locator('details[data-action-path="/notification-preferences"]');await pref.getByRole('combobox',{name:/^Notification event/}).selectOption('approval.requested');
    const denied=ep.waitForResponse(r=>r.url().endsWith('/notification-preferences')&&r.request().method()==='POST');await pref.getByRole('button',{name:'Save preference',exact:true}).click();assert.equal((await denied).status(),422);await pref.getByRole('alert').waitFor();
    await captureScreens(ep,{path:`${out}/notification-preferences-${width}.png`,fullPage:true});
    assert.ok(await ep.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const ruleCard=page.locator('section.connection-record').filter({has:page.getByRole('heading',{name:`Resolved requester ${width}`,exact:true})});
    const disabled=page.waitForResponse(r=>r.url().endsWith('/notification-rules')&&r.request().method()==='POST');await ruleCard.getByRole('button',{name:'Disable rule',exact:true}).click();assert.equal((await disabled).status(),201);

   }
   assert.deepEqual(errors,[]);console.log('PASS fresh portal inbox, ticket link and reopen control, revoked agent readership, and native notification rules, audit and preferences');
  }catch(error){await debugPage?.screenshot({path:`${out}/notification-failure.png`,fullPage:true}).catch(()=>{});throw error}finally{await browser.close()}
}

async function ticketWorkflowJourney() {
  const base = process.env.LINEN_TEST_URL;
  if (!base) throw Error('Use tests/ui/run.mjs tests/ui/notification-browser.mjs');
  const password = 'synthetic-workflow-browser-1';
  const noticeTitle = 'Ticket routed to your support group';
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
  });

  try {
    const owner = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    owner.on('pageerror', error => errors.push(String(error)));
    await owner.goto(base + '/app');
    await owner.getByLabel('Your name').fill('Avery Owner');
    await owner.getByLabel('Workspace name').fill('Northstar Studio');
    await owner.getByLabel('Work email').fill('avery@northstar.example');
    await owner.getByLabel('Password', { exact: true }).fill(password);
    await owner.getByRole('button', { name: 'Create workspace' }).click();
    await owner.getByRole('heading', { name: 'Requests', exact: true }).waitFor();
    await finishFirstRun(owner, base);

    const api = apiFor(owner);
    const leads = [];
    for (const [name, email] of [['Jordan Lead', 'jordan@northstar.example'], ['Casey Lead', 'casey@northstar.example']]) {
      const member = await api('/members', { name, email, password, roles: ['operator'] });
      const page = await browser.newPage();
      await signIn(page, base, email, password);
      leads.push({ name, id: member.id, page, api: apiFor(page) });
    }
    const [jordan, casey] = leads;
    const notices = async lead => (await lead.api('/notification-inbox')).items.filter(item => item.subject === noticeTitle);
    const ticket = (title, extra = {}) => api('/work', { title, body: title, deduplicationKey: title, ...extra });
    const work = async id => (await api(`/work/${id}`)).work;
    const assignments = async id => (await api(`/work/${id}/assignments`)).items;

    async function submit(page, path, button, status) {
      const response = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === 'POST');
      await button.click();
      const result = await response;
      assert.equal(result.status(), status, await result.text());
      return result;
    }

    async function requestStatus(page, path, body) {
      return page.evaluate(async ({ path, body }) => {
        const session = await (await fetch('/api/v1/session')).json();
        return (await fetch('/api/v1' + path, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json', 'X-Linen-CSRF': session.csrfToken },
          body: body ? JSON.stringify(body) : undefined,
        })).status;
      }, { path, body });
    }

    async function classify(id, priority, category = 'hardware') {
      const path = `/work/${id}/classification`, current = await api(path);
      return api(path + '/override', {
        revision: current.revision, workRevision: current.workRevision, type: 'incident',
        category, subcategory: category === 'hardware' ? 'laptop' : 'vpn', priority,
        impact: 'high', urgency: 'high', reason: 'Reviewed during triage',
      });
    }

    await owner.getByRole('link', { name: 'Settings', exact: true }).click();
    await owner.getByRole('link', { name: 'Ticket workflow', exact: true }).click();
    await owner.getByRole('heading', { name: 'No workflow published', exact: true }).waitFor();
    await owner.getByText('Add a support group and designate a lead below to start.', { exact: true }).waitFor();
    const hardware = await action(owner, 'Add support group', { name: 'Hardware Support' }, '/work-groups', 'Create group', 201);
    await api(`/work-groups/${hardware.id}/members`, { userId: casey.id, lead: false });
    await action(owner, 'Designate a lead for Hardware Support', { userId: jordan.id }, `/work-groups/${hardware.id}/members`, 'Save group lead');
    await api(`/work-groups/${hardware.id}/assignment`, { mode: 'round_robin', maxOpen: 1 });
    const escalation = await action(owner, 'Add support group', { name: 'Emergency Support' }, '/work-groups', 'Create group', 201);
    await action(owner, 'Designate a lead for Emergency Support', { userId: casey.id }, `/work-groups/${escalation.id}/members`, 'Save group lead');
    assert.equal(await requestStatus(jordan.page, '/ticket-workflow'), 403);
    assert.equal(await requestStatus(jordan.page, '/ticket-workflow/preview', {}), 403);
    assert.equal(await requestStatus(jordan.page, '/ticket-workflow/publish', {}), 403);

    const form = owner.getByRole('form', { name: 'Edit ticket workflow' });
    assert.equal(await form.getByLabel('Ticket category').inputValue(), 'hardware');
    assert.equal(await form.getByLabel('Ticket priority').inputValue(), 'P1');
    await form.getByLabel('Support group', { exact: true }).selectOption(hardware.id);
    await form.getByLabel('Sample priority').selectOption('P2');
    await submit(owner, '/ticket-workflow/preview', form.getByRole('button', { name: 'Preview rule' }), 200);
    await form.getByText('This sample does not match the rule.', { exact: true }).waitFor();
    await form.getByLabel('Sample priority').selectOption('P1');
    const control = await ticket('Laptop outage before publication');
    const beforePreview = await work(control.id);
    await submit(owner, '/ticket-workflow/preview', form.getByRole('button', { name: 'Preview rule' }), 200);
    await form.getByText('This sample would route to Hardware Support and send Jordan Lead a portal notice.', { exact: true }).waitFor();
    assert.equal((await api('/ticket-workflow')).current, null);
    assert.deepEqual(await work(control.id), beforePreview);
    assert.deepEqual(await assignments(control.id), []);
    assert.deepEqual(await notices(jordan), []);
    await classify(control.id, 'P1');
    assert.equal((await work(control.id)).group_id, null);
    assert.deepEqual(await notices(jordan), []);

    await submit(owner, '/ticket-workflow/publish', form.getByRole('button', { name: 'Publish version 1' }), 201);
    await owner.getByRole('heading', { name: 'Published version 1' }).waitFor();
    assert.equal(await requestStatus(owner, '/ticket-workflow/publish', {
      category: 'hardware', priority: 'P1', groupId: hardware.id, leadId: casey.id, expectedVersion: 1,
    }), 422, 'A lead from another group cannot receive the notice');
    assert.equal(await requestStatus(owner, '/ticket-workflow/publish', {
      category: 'hardware', priority: 'P1', groupId: hardware.id, leadId: jordan.id, expectedVersion: 0,
    }), 409, 'A stale editor cannot overwrite the published version');

    for (const [title, priority, category, extra] of [
      ['Planned laptop repair', 'P2', 'hardware', {}],
      ['Urgent VPN outage', 'P1', 'network', {}],
      ['Restricted laptop outage', 'P1', 'hardware', { sensitivity: 'restricted' }],
    ]) {
      const other = await ticket(title, extra);
      await classify(other.id, priority, category);
      assert.equal((await work(other.id)).group_id, null, title);
      assert.deepEqual(await assignments(other.id), []);
    }
    assert.deepEqual(await notices(jordan), []);

    const payroll = await api('/services', {
      name: 'Payroll service', ciType: 'business_service', description: 'Payroll', businessImpact: 'Payroll unavailable',
      provenance: 'observed', source: 'Service register', observedAt: new Date().toISOString(), freshnessMs: 86400000,
    });
    const payrollTicket = await ticket('Payroll hardware outage', { context: { serviceId: payroll.id } });
    assert.equal((await work(payrollTicket.id)).group_id, null);
    await api(`/work-routing/support-groups/${payroll.id}`, { groupId: escalation.id });
    await classify(payrollTicket.id, 'P1');
    assert.equal((await work(payrollTicket.id)).group_id, escalation.id, 'The configured service support group takes precedence');
    assert.deepEqual(await notices(jordan), []);
    assert.deepEqual(await notices(casey), []);

    const first = await ticket('Laptop outage under version one');
    const snapshot = await api(`/work/${first.id}/classification`);
    assert.equal((await work(first.id)).group_id, null);
    await owner.goto(base + `/app#/work/${first.id}`);
    const triage = owner.getByRole('region', { name: 'Classification and priority' });
    await triage.getByRole('button', { name: 'Override classification' }).click();
    const override = triage.getByRole('form', { name: 'Override classification' });
    await override.getByLabel('Ticket type').selectOption('incident');
    await override.getByLabel('Category', { exact: true }).selectOption('hardware');
    await override.getByLabel('Subcategory', { exact: true }).selectOption('laptop');
    await override.getByLabel('Impact', { exact: true }).selectOption('high');
    await override.getByLabel('Urgency', { exact: true }).selectOption('high');
    await override.getByLabel('Override reason').fill('Office hardware failure is blocking work.');
    const applied = await submit(owner, `/work/${first.id}/classification/override`, override.getByRole('button', { name: 'Save classification override' }), 200);
    assert.equal((await applied.json()).current.priority, 'P1');
    assert.equal(await requestStatus(owner, `/work/${first.id}/classification/override`, {
      ...(applied.request().postDataJSON()), revision: snapshot.revision, workRevision: snapshot.workRevision,
    }), 409);
    const firstWork = await work(first.id), firstHistory = await assignments(first.id), firstNotices = await notices(jordan);
    assert.equal(firstWork.group_id, hardware.id);
    assert.equal(firstWork.assignee_id, casey.id);
    assert.deepEqual(firstHistory.map(row => [row.actorId, row.to.groupId, row.to.assigneeId, row.method]),
      [['ticket-workflow:1', hardware.id, casey.id, 'round_robin']]);
    assert.deepEqual(firstNotices.map(row => row.workId), [first.id]);
    assert.deepEqual(await notices(casey), []);

    await jordan.page.getByRole('button', { name: 'Your workspace and account' }).click();
    await jordan.page.getByRole('link', { name: 'Notification preferences' }).click();
    const inbox = jordan.page.getByRole('region', { name: 'Your notification inbox' });
    const notice = inbox.getByRole('article').filter({
      has: jordan.page.getByRole('heading', { name: noticeTitle, exact: true }),
    });
    await notice.waitFor();
    assert.equal(await notice.count(), 1);
    await notice.getByRole('link', { name: 'Open ticket' }).click();
    await jordan.page.getByRole('heading', { name: firstWork.title, exact: true }).waitFor();

    await owner.goto(base + '/app#/ticket-workflow');
    await form.getByLabel('Support group', { exact: true }).selectOption(escalation.id);
    await submit(owner, '/ticket-workflow/publish', form.getByRole('button', { name: 'Publish version 2' }), 201);
    await owner.getByRole('heading', { name: 'Published version 2' }).waitFor();
    assert.deepEqual(await work(first.id), firstWork);
    assert.deepEqual(await assignments(first.id), firstHistory);
    assert.deepEqual(await notices(jordan), firstNotices);

    const second = await ticket('Laptop outage under version two');
    await classify(second.id, 'P1');
    assert.equal((await work(second.id)).group_id, escalation.id);
    assert.deepEqual((await assignments(second.id)).map(row => row.actorId), ['ticket-workflow:2']);
    await classify(first.id, 'P1');
    await classify(control.id, 'P1');
    assert.equal((await work(first.id)).group_id, hardware.id);
    assert.equal((await work(control.id)).group_id, null);
    assert.deepEqual(await assignments(first.id), firstHistory);
    assert.deepEqual(await notices(jordan), firstNotices);
    assert.deepEqual((await notices(casey)).map(row => row.workId), [second.id]);

    await api(`/work-groups/${escalation.id}/members`, { userId: casey.id, lead: false });
    const afterRevocation = await ticket('Laptop outage after lead revocation');
    await classify(afterRevocation.id, 'P1');
    assert.equal((await work(afterRevocation.id)).group_id, null);
    assert.deepEqual(await assignments(afterRevocation.id), []);
    assert.deepEqual(await notices(casey), [], 'A former lead cannot read workflow notices');
    assert.deepEqual(errors, []);
    console.log('PASS API-002 browser: owner group and lead setup, harmless preview, classification routes and notifies once, and later versions affect only new classifications.');
  } finally {
    await browser.close();
  }
}

switch (process.argv[2]) {
  case 'ticket-workflow': await ticketWorkflowJourney(); break;
  default: await notificationJourney();
}
