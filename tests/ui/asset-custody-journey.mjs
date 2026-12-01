import assert from 'node:assert/strict';
import { action, apiFor, fields, requestWork, signIn } from './connected-helpers.mjs';
import { captureJourney } from './viewport-evidence.mjs';

export async function assetLifecycleJourney(page, personId, out) {
  const api=apiFor(page),base=new URL(page.url()).origin;
  for (const width of [1440]) {
    await page.setViewportSize({width,height:1000});
    await page.goto(base+'/app#/assets');
    const serial=`NS-MACBOOK-DENVER-${width}`;
    const asset=await action(page,'Record a device',{
      serial,source:'Northstar purchase order PO-1042',location:'Denver stockroom',procured:true,
    },'/assets','Save',201);
    const card=page.locator('.connection-record').filter({has:page.getByRole('heading',{name:serial,exact:true})});
    await card.locator('.badge').getByText('procured',{exact:true}).waitFor();
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/ASSET-004-procured-${width}.png`,fullPage:true});
    async function command(kind,expected=200,certificate={}) {
      await action(page,'Record a custody change',{
        command:kind,personId:['assign','receive','return','loan'].includes(kind) && kind!=='receive' ? personId : '',
        evidence:`IT equipment desk: ${kind} receipt for Morgan Chen`,...certificate,
      },`/assets/${asset.id}/commands`,'Save',expected);
      if (expected === 200) { await page.reload(); await card.getByRole('heading',{name:serial,exact:true}).waitFor(); }
    }
    await command('receive');
    await command('assign');
    await command('receive');
    const certificate={certificatePartner:'Front Range ITAD',certificateStandard:'R2v3',certificateReference:'https://records.example.test/itad/PO-1042.pdf'};
    await command('dispose',422,certificate);
    await card.locator('.badge').getByText('received',{exact:true}).waitFor();
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/ASSET-004-assigned-refusal-${width}.png`,fullPage:true});
    await command('repair');
    await command('return');
    await command('loan');
    await card.locator('.badge').getByText('loaned',{exact:true}).waitFor();
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/ASSET-004-loaned-${width}.png`,fullPage:true});
    await command('return');
    await command('retire');
    await command('dispose',422,{certificatePartner:'',certificateStandard:'',certificateReference:''});
    await command('dispose',200,certificate);
    await card.locator('.badge').getByText('disposed',{exact:true}).waitFor();
    const history=card.locator('details').filter({has:page.getByText('Serial-level custody history',{exact:true})});
    await history.locator('summary').click();
    const link=history.getByRole('link',{name:'ITAD disposal certificate'});
    await link.waitFor();
    assert.equal(await link.getAttribute('href'),certificate.certificateReference,'ASSET-004 preserves the actual certificate reference');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'ASSET-004 fits the viewport');
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/ASSET-004-disposed-${width}.png`,fullPage:true});
    await link.scrollIntoViewIfNeeded();
    process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/ASSET-004-certificate-${width}.png`});
    const result=await api(`/assets/${asset.id}/history`);
    assert.ok(result.items.every(e=>e.actor_id&&e.created_at&&e.evidence));
    assert.deepEqual(result.items.map(e=>e.kind),['procure','receive','assign','receive','repair','return','loan','return','retire','dispose']);
    console.log(`PASS ASSET-004: physical lifecycle, loan, assigned/certificate refusals and attributed disposal at ${width}`);
  }
}

async function post(page, path, body) {
  return page.evaluate(async ({path,body}) => {
    const session = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1'+path, {method:'POST',
      headers:{'Content-Type':'application/json','X-Linen-CSRF':session.csrfToken},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  }, {path,body});
}

function submitted(page, path, button) {
  return Promise.all([
    page.waitForResponse(response => response.url().endsWith(path) && response.request().method()==='POST'),
    button.click(),
  ]).then(([response])=>response);
}

export async function assetSwapJourney({browser,page,api,base,out,ownerId}) {
  const suffix=crypto.randomUUID().slice(0,6), password='Synthetic-swap-browser-2026';
  const employeeEmail=`swap-employee-${suffix}@example.test`, operatorEmail=`swap-operator-${suffix}@example.test`;
  const employee=await api('/members',{name:'Desk pickup employee',email:employeeEmail,password,roles:['employee'],isPerson:true});
  const technician=await api('/members',{name:'Desk pickup technician',email:operatorEmail,password,roles:['operator']});
  const person=(await api('/people')).items.find(p=>p.id===employee.personId);
  await api(`/people/${person.id}/binding`,{expectedRevision:person.revision,memberId:employee.id,managerId:ownerId});
  const oldSerial=`OLD-LAPTOP-${suffix}`, replacementSerial=`REPLACEMENT-LAPTOP-${suffix}`;
  const old=await api('/assets',{serial:oldSerial,source:'Synthetic asset register',location:'Denver'});
  const replacement=await api('/assets',{serial:replacementSerial,source:'Synthetic observed stock',location:'Denver'});
  await api(`/assets/${old.id}/commands`,{command:'assign',revision:1,personId:person.id,evidence:'Existing employee custody'});

  const catalogName=`Desk pickup replacement ${suffix}`;
  await page.goto(base+'/app#/connections');
  const catalogForm=page.locator('details[data-action-path="/catalog"]');
  await catalogForm.locator(':scope > summary').click();
  await catalogForm.getByLabel('Item name').fill(catalogName);
  await catalogForm.getByLabel('Item kind').selectOption('device');
  await catalogForm.getByLabel('Reviewed target or service name').fill(`laptop-${suffix}`);
  await catalogForm.getByLabel('Fulfilment owner').selectOption(ownerId);
  await catalogForm.getByLabel('Desk-pickup laptop swap').check();
  const created=await submitted(page,'/api/v1/catalog',catalogForm.getByRole('button',{name:'Save catalog item'}));
  assert.equal(created.status(),201,await created.text());
  const catalog=await created.json();

  const employeePage=await browser.newPage(), operatorPage=await browser.newPage();
  try {
    await signIn(employeePage,base,employeeEmail,password);
    const workId=await requestWork(employeePage,base,`Replace my broken laptop at the Denver desk ${suffix}`);
    const title=(await api(`/work/${workId}`)).work.title;
    const chooser=employeePage.locator('details[data-action-path$="/fulfilment"]');
    await chooser.locator(':scope > summary').click();
    await chooser.getByLabel('Service',{exact:true}).selectOption(catalog.id);
    await chooser.getByLabel(/What do you need it for/).fill('The existing laptop is broken');
    const selected=await submitted(employeePage,`/work/${workId}/fulfilment`,chooser.getByRole('button',{name:'Save',exact:true}));
    assert.equal(selected.status(),201,await selected.text());
    let duties=(await api(`/work/${workId}/obligations`)).items;
    const pickup=duties.find(o=>o.kind==='device.pickup');
    assert.equal(pickup.state,'blocked');
    const pickupPath=`/asset-swaps/${pickup.id}/pickup`, writeOffPath=`/asset-swaps/${pickup.id}/write-off`;
    const receipt={revision:pickup.revision,oldAssetId:old.id,replacementAssetId:replacement.id,evidence:'Employee collected the replacement at the Denver desk'};
    assert.equal((await post(page,pickupPath,receipt)).body.error?.code,'pickup_not_ready');
    assert.equal((await post(page,writeOffPath,{revision:1,reason:'Missing'})).body.error?.code,'write_off_unavailable');

    await page.goto(base+'/app#/decisions');
    const decision=page.locator('article.decision').filter({has:page.getByRole('heading',{name:title,exact:true})});
    const approved=await submitted(page,`/work/${workId}/fulfilment/approve`,decision.getByRole('button',{name:'Approve this request'}));
    assert.equal(approved.status(),200,await approved.text());

    await signIn(operatorPage,base,operatorEmail,password);
    await operatorPage.goto(base+'/app#/assets');
    const technicianSwap=operatorPage.getByRole('article',{name:title,exact:true});
    await technicianSwap.getByText('Record replacement pickup',{exact:true}).click();
    await fields(technicianSwap,{oldAssetId:old.id,replacementAssetId:replacement.id,evidence:receipt.evidence});
    const received=await submitted(operatorPage,pickupPath,technicianSwap.getByRole('button',{name:'Record pickup',exact:true}));
    assert.equal(received.status(),200,await received.text());
    const pickupResult=await received.json();
    await technicianSwap.getByText('Old laptop return is open.',{exact:false}).waitFor();
    await technicianSwap.locator('.badge').getByText('open',{exact:true}).waitFor();
    assert.equal(await technicianSwap.getByText('Write off old laptop',{exact:true}).count(),0);
    await captureJourney(operatorPage,{path:`${out}/ASSET-011-return-open.png`,fullPage:true});
    const history=await api(`/assets/${replacement.id}/history`);
    assert.equal(history.asset.state,'received');
    assert.ok(history.items.some(e=>e.id===pickupResult.custodyEventId && e.actor_id===technician.id && e.person_id===person.id && e.evidence===receipt.evidence));
    assert.equal((await api('/assets')).items.find(asset=>asset.id===old.id).person_id,person.id);
    assert.equal((await post(page,pickupPath,receipt)).status,409,'Retrying pickup cannot create another custody event');

    duties=(await api(`/work/${workId}/obligations`)).items;
    const returnDuty=duties.find(o=>o.kind==='device.swap_return');
    assert.deepEqual(duties.map(o=>[o.kind,o.state]).sort(),[['device.pickup','verified'],['device.swap_return','pending']]);
    await employeePage.reload();
    const employeeReturn=employeePage.locator('details.obligation').filter({hasText:'Return old laptop'});
    await employeeReturn.locator('summary').click();
    await employeeReturn.getByText(oldSerial,{exact:true}).waitFor();
    assert.equal(await employeeReturn.getByRole('link',{name:'Open laptop swaps in Devices'}).count(),0);
    const revision=(await api(`/work/${workId}`)).work.revision;
    const close={command:'close',reason:'Laptop swap finished',revision};
    assert.equal((await post(page,`/work/${workId}/commands`,close)).body.error?.code,'obligations_open');
    assert.equal((await api(`/work/${workId}`)).work.state,'open');
    const other=await api('/work',{title:'Separate service request',body:'Separate work',deduplicationKey:crypto.randomUUID()});
    assert.equal((await post(page,`/work/${workId}/merge`,{intoId:other.id,reason:'Duplicate'})).body.error?.code,'obligations_open');

    const reason='Old laptop lost in transit and cannot be recovered';
    assert.equal((await post(operatorPage,writeOffPath,{revision:returnDuty.revision,reason})).status,403);
    assert.equal((await post(page,writeOffPath,{revision:returnDuty.revision,reason:'   '})).status,400);
    await page.goto(base+'/app#/assets');
    const swap=page.getByRole('article',{name:title,exact:true});
    await swap.getByText('Write off old laptop',{exact:true}).click();
    await fields(swap,{reason});
    const writtenOff=await submitted(page,writeOffPath,swap.getByRole('button',{name:'Record write-off'}));
    assert.equal(writtenOff.status(),200,await writtenOff.text());
    const writeOffResult=await writtenOff.json();
    await page.reload();
    await swap.locator('.badge').getByText('closed',{exact:true}).waitFor();
    await swap.getByText(reason,{exact:true}).waitFor();
    const oldHistory=await api(`/assets/${old.id}/history`);
    assert.equal(oldHistory.asset.state,'written_off');
    assert.ok(oldHistory.items.some(e=>e.id===writeOffResult.custodyEventId && e.kind==='write_off' && e.actor_id===ownerId && e.evidence===reason));
    await captureJourney(page,{path:`${out}/ASSET-011-written-off.png`,fullPage:true});

    await api(`/work/${workId}/commands`,close);
    assert.equal((await api(`/work/${workId}`)).work.state,'closed');
    assert.deepEqual((await api(`/work/${workId}/obligations`)).items.map(o=>o.state).sort(),['done','verified']);
  } finally {
    await employeePage.close();
    await operatorPage.close();
  }
  console.log('PASS ASSET-011 approved desk pickup, outstanding return, reasoned owner write-off and ticket close');
}
