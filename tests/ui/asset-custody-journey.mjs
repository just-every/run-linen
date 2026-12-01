import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { action, apiFor, fields, finishFirstRun, requestWork, signIn } from './connected-helpers.mjs';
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

export async function assetTagBrowser(base, db) {
  const browser = await chromium.launch({
    ...(process.env.LINEN_CHROMIUM_EXECUTABLE ? { executablePath: process.env.LINEN_CHROMIUM_EXECUTABLE } : {}),
    headless: true,
    args: ["--no-sandbox", "--use-mock-keychain", "--password-store=basic"],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.addInitScript(() => {
      const camera = window.assetTagCamera = { frame: null, track: null, constraints: null };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async constraints => {
        camera.constraints = constraints;
        if (!camera.frame) throw new DOMException("Fixture denies camera access", "NotAllowedError");
        const canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = 540;
        const ctx = canvas.getContext("2d");
        const image = new Image();
        if (camera.frame !== "blank") {
          image.src = camera.frame;
          await image.decode();
        }
        const stream = canvas.captureStream(12);
        camera.track = stream.getVideoTracks()[0];
        const timer = setInterval(() => {
          if (stream.getVideoTracks()[0].readyState === "ended") return clearInterval(timer);
          ctx.fillStyle = "white";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (image.complete && image.naturalWidth)
            ctx.drawImage(image, (canvas.width - image.width) / 2, (canvas.height - image.height) / 2);
        }, 84);
        return stream;
      } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(String(error)));
    await page.goto(base + "/app");
    await page.getByLabel("Your name").fill("Asset scan owner");
    await page.getByLabel("Workspace name").fill("Asset scan workshop");
    await page.getByLabel("Work email").fill("asset-scan-owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("Synthetic-assets-browser-2026");
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("heading", { name: "Requests", exact: true }).waitFor();
    await finishFirstRun(page, base);
    const api = apiFor(page);
    await api("/assets", { serial: "DUPLICATE-1", assetTag: "LINEN-DUP-42", source: "Stock receipt 43" });
    await api("/assets", { serial: "DUPLICATE-2", assetTag: "LINEN-DUP-42", source: "Stock receipt 44" });
    await db.batch([
      db.prepare("INSERT INTO workspaces VALUES (?, ?, ?)").bind("asset-tag-foreign", "Other workshop", "2026-01-01"),
      db.prepare(`INSERT INTO work_assets (id,workspace_id,serial,state,source,observed_at,asset_tag)
        VALUES (?, ?, ?, 'stock', ?, ?, ?)`).bind("asset-tag-foreign-record", "asset-tag-foreign", "FOREIGN-LAPTOP-42", "Foreign receipt", "2026-01-01", "LINEN-FOREIGN-42"),
      // A matching tag outside the signed-in workspace must not make the local tag ambiguous.
      db.prepare(`INSERT INTO work_assets (id,workspace_id,serial,state,source,observed_at,asset_tag)
        VALUES (?, ?, ?, 'stock', ?, ?, ?)`).bind("asset-tag-shared-record", "asset-tag-foreign", "FOREIGN-SHARED-42", "Foreign receipt", "2026-01-01", "LINEN-LAPTOP+42"),
    ]);

    const devices = base + "/app#/assets";
    const form = page.getByRole("form", { name: "Find a device by asset tag" });
    const scanButton = form.getByRole("button", { name: "Scan with camera" });
    const waitForLookup = () => page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/assets/lookup");
    async function scan(fixture) {
      const image = await readFile(new URL(`./fixtures/asset-tags/${fixture}.png`, import.meta.url));
      await page.evaluate(frame => { window.assetTagCamera.frame = frame; }, `data:image/png;base64,${image.toString("base64")}`);
      const lookup = waitForLookup();
      await scanButton.click();
      const response = await lookup;
      await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "ended");
      return response;
    }
    async function openCustody(asset) {
      await page.waitForURL(devices + "/" + asset.id);
      await page.getByRole("heading", { name: "SCAN-LAPTOP-42", exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "DUPLICATE-1", exact: true }).count(), 0);
      const history = page.locator("details").filter({ has: page.getByText("Serial-level custody history", { exact: true }) });
      if (!await history.evaluate(details => details.open)) await history.locator(":scope > summary").click();
      await history.getByText("Stock receipt 42", { exact: true }).first().waitFor();
      await page.getByRole("link", { name: "All devices", exact: true }).click();
      await scanButton.waitFor();
    }

    await page.goto(devices);
    await scanButton.waitFor();
    await page.getByRole("heading", { name: "DUPLICATE-1", exact: true }).waitFor();
    // Another technician can record a device while the Devices list is already open.
    const asset = await api("/assets", { serial: "SCAN-LAPTOP-42", assetTag: "LINEN-LAPTOP+42", source: "Stock receipt 42" });
    assert.equal(await page.getByRole("heading", { name: "SCAN-LAPTOP-42", exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.assetTagCamera.constraints), null, "Camera starts only after a tap");
    assert.equal(await page.evaluate(() => innerWidth), 390);
    for (const fixture of ["laptop-code128", "laptop-qr"]) {
      const response = await scan(fixture);
      assert.equal(response.status(), 200);
      assert.deepEqual(await response.json(), { id: asset.id });
      assert.equal(await page.evaluate(() => window.assetTagCamera.constraints.video.facingMode.ideal), "environment");
      await openCustody(asset);
    }
    for (const fixture of ["duplicate-code128", "foreign-code128"]) {
      const response = await scan(fixture);
      assert.equal(response.status(), 404);
      assert.deepEqual(await response.json(), { error: { code: "not_found", message: "No unique device matches this asset tag." } });
      await form.getByRole("alert").getByText("No unique device matches this asset tag.").waitFor();
      assert.equal(page.url(), devices);
      assert.equal(await page.getByRole("heading", { name: "FOREIGN-LAPTOP-42", exact: true }).count(), 0);
    }

    await page.evaluate(() => { window.assetTagCamera.frame = "blank"; });
    await scanButton.click();
    await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "live");
    await form.getByRole("button", { name: "Stop camera" }).click();
    await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "ended");
    await page.evaluate(() => { window.assetTagCamera.frame = null; });
    await scanButton.click();
    await form.getByText("Camera unavailable. Enter the asset tag to open the device.").waitFor();
    await form.getByLabel("Asset tag", { exact: true }).fill("LINEN-LAPTOP+42");
    const lookup = waitForLookup();
    await form.getByRole("button", { name: "Open device" }).click();
    assert.equal((await lookup).status(), 200);
    await openCustody(asset);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    console.log("PASS CHANNEL-005: Code 128 and QR camera frames open custody at 390 px, duplicate and foreign tags reveal no record, and manual entry works after denial");
  } finally {
    await browser.close();
  }
}
