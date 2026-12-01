import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export async function attachArchiveContracts(ok,auth) {
  const records=await ok('/fixtures/records','GET',undefined,auth),device=records.assets[0],work=records.work[0];
  const vendor=await ok('/suppliers','POST',{name:'AppleCare archive vendor',services:[records.services[0].id],contract:'AppleCare PO-1042',currency:'USD',cost:249,costPeriod:'annual',renewalAt:'2030-01-01T00:00:00Z'},auth,201);
  await ok(`/assets/${device.id}/contracts`,'POST',{kind:'warranty',name:'AppleCare archive coverage',vendorId:vendor.id,reference:'https://records.example.test/applecare.pdf',coverage:'Hardware repairs',startsAt:'2026-01-01',expiresAt:'2030-01-01',manufacturer:'apple'},auth,201);
  await ok(`/work/${work.id}/repair-assets`,'POST',{assetId:device.id},auth);
}
export async function checkArchiveContracts(ok,auth) {
  const records=await ok('/fixtures/records','GET',undefined,auth),device=records.assets[0],work=records.work[0];
  const contracts=await ok(`/assets/${device.id}/contracts`,'GET',undefined,auth);
  assert.equal(contracts.items.length,1,'ASSET-007 contract survives native restore');
  assert.equal(contracts.items[0].name,'AppleCare archive coverage');
  assert.equal(contracts.items[0].vendor.name,'AppleCare archive vendor');
  const repairs=await ok(`/work/${work.id}/repair-assets`,'GET',undefined,auth);
  assert.equal(repairs.items[0].items[0].id,contracts.items[0].id,'ASSET-007 repair and vendor relationships remap together');
  console.log('PASS ASSET-007 native archive restores contract, vendor, asset and repair relationships under the existing execution hold');
}

export async function assetSwapArchiveChecks(ok, request, auth, owner, database) {
  async function newWorkspace() {
    const {email} = await ok('/fixtures/tenant','POST',{},owner);
    return auth(await request('/login','POST',{email,password:'destination secure password'}));
  }
  const source = await newWorkspace(), destination = await newWorkspace();
  const post = (path, body, status = 200) => ok(path,'POST',body,source,status);
  const get = (path, workspace = source) => ok(path,'GET',undefined,workspace);
  const sourcePrincipal = (await get('/session')).principal;
  const member = await post('/members',{
    name:'Archive swap employee',email:'archive-swap-employee@example.test',
    password:'Synthetic swap password',roles:['employee'],isPerson:true,
  },201);
  const person = (await get('/people')).items.find(p => p.id === member.personId);
  await post(`/people/${person.id}/binding`,{
    expectedRevision:person.revision,memberId:member.id,managerId:sourcePrincipal.userId,
  });
  const catalogName = 'Archive desk pickup';
  const catalog = await post('/catalog',{
    name:catalogName,kind:'device',target:'Replacement laptop',ownerId:sourcePrincipal.userId,deskPickupSwap:true,
  },201);
  const old = await post('/assets',{serial:'ARCHIVE-SWAP-OLD',source:'Synthetic asset register'},201);
  const replacement = await post('/assets',{serial:'ARCHIVE-SWAP-NEW',source:'Synthetic asset register'},201);
  await post(`/assets/${old.id}/commands`,{revision:1,command:'assign',personId:person.id,evidence:'Assigned laptop'});

  async function newRequest(title) {
    const work = await post('/work',{title,body:title,beneficiaryId:member.id,deduplicationKey:crypto.randomUUID()},201);
    await post(`/work/${work.id}/fulfilment`,{catalogId:catalog.id,beneficiaryId:member.id,purpose:title},201);
    const {items} = await get(`/work/${work.id}/obligations`);
    return {work, pickup:items.find(item => item.kind === 'device.pickup')};
  }
  const cancelled = await newRequest('Cancelled before pickup');
  await post(`/work/${cancelled.work.id}/commands`,{revision:1,command:'cancel',reason:'Replacement no longer needed'});
  assert.equal((await get(`/work/${cancelled.work.id}/obligations`)).items[0].state,'cancelled');
  assert.ok(!(await get('/asset-swaps')).items.some(item => item.id === cancelled.pickup.id));

  const {work,pickup} = await newRequest('Portable written-off swap');
  const decision = (await get('/fulfilment-decisions')).items.find(item => item.workId === work.id);
  assert.ok(decision);
  await post(`/work/${work.id}/fulfilment/approve`,{
    ...decision,expectedHolderId:decision.holderId,idempotencyKey:crypto.randomUUID(),
  });
  const pickupPath = `/asset-swaps/${pickup.id}/pickup`, writeOffPath = `/asset-swaps/${pickup.id}/write-off`;
  const pickupEvidence = 'Employee collected the replacement at the desk';
  const writeOffReason = 'Old laptop cannot be recovered';
  const received = await post(pickupPath,{revision:pickup.revision,oldAssetId:old.id,replacementAssetId:replacement.id,evidence:pickupEvidence});
  await post(`/work/${work.id}/commands`,{revision:1,command:'cancel',reason:'Cancel the service ticket after handoff'});
  const returned = (await get('/asset-swaps')).items.find(item => item.id === pickup.id).returnDuty;
  assert.equal(returned.state,'pending','Cancelling after handoff retains the physical return duty');
  const writtenOff = await post(writeOffPath,{revision:returned.revision,reason:writeOffReason});
  assert.equal((await get('/asset-swaps',destination)).items.length,0);
  assert.equal((await request(pickupPath,'POST',{revision:pickup.revision},destination)).status,404);
  assert.equal((await request(writeOffPath,'POST',{revision:returned.revision,reason:writeOffReason},destination)).status,404);
  assert.equal((await request(`/assets/${old.id}/history`,'GET',undefined,destination)).status,404);

  async function transfer(from, to) {
    const exp = await ok('/exports','POST',{idempotencyKey:crypto.randomUUID()},from,201);
    let manifest;
    for (let n = 0; n < 30; n++) {
      const next = await ok(`/exports/${exp.id}/advance`,'POST',{},from);
      if (next.state === 'ready') { manifest = next; break; }
    }
    assert.ok(manifest,'Swap archive is ready');
    const imp = await ok('/imports','POST',{manifest,idempotencyKey:crypto.randomUUID()},to,201);
    for (const chunk of manifest.chunks) {
      const response = await request(`/exports/${exp.id}/chunks/${chunk.ordinal}`,'GET',undefined,from);
      assert.equal(response.status,200);
      await ok(`/imports/${imp.id}/chunks/${chunk.ordinal}`,'PUT',Buffer.from(await response.arrayBuffer()),to,200,true);
    }
    const report = await ok(`/imports/${imp.id}/dry-run`,'POST',{},to);
    assert.equal(report.unresolvedReferences,0,JSON.stringify(report));
    let result;
    for (let n = 0; n < 30; n++) {
      result = await ok(`/imports/${imp.id}/resume`,'POST',{acceptSemanticLoss:true},to);
      if (result.state !== 'applying') break;
    }
    assert.equal(result.state,'restored',JSON.stringify(result.target));
    return result.target;
  }
  const imported = await transfer(source,destination);
  assert.ok(imported.some(row => row.table_name === 'work_fulfilment_approvals' && row.state === 'history_only'));
  const items = (await get('/asset-swaps',destination)).items;
  assert.equal(items.length,1);
  const [swap] = items;
  assert.notEqual(swap.id,pickup.id);
  assert.equal(swap.returnDuty.serial,'ARCHIVE-SWAP-OLD');
  assert.equal(swap.returnDuty.replacementSerial,'ARCHIVE-SWAP-NEW');
  assert.equal(swap.returnDuty.state,'done');
  assert.equal(swap.returnDuty.reason,writeOffReason);
  assert.equal(swap.returnDuty.canWriteOff,false);
  const restoredCatalog = (await get('/catalog',destination)).items.find(item => item.name === catalogName);
  assert.equal(restoredCatalog.desk_pickup_swap,1);
  const assets = (await get('/assets',destination)).items;
  const restoredOld = assets.find(asset => asset.serial === 'ARCHIVE-SWAP-OLD');
  const restoredReplacement = assets.find(asset => asset.serial === 'ARCHIVE-SWAP-NEW');
  for (const [asset, sourceEvent, kind, evidence] of [
    [restoredOld,writtenOff.custodyEventId,'write_off',writeOffReason],
    [restoredReplacement,received.custodyEventId,'desk_pickup',pickupEvidence],
  ]) {
    const history = await get(`/assets/${asset.id}/history`,destination);
    const receipt = history.items.find(item => item.kind === kind);
    assert.equal(receipt.evidence,evidence);
    assert.notEqual(receipt.id,sourceEvent,'The import remaps the source event identity');
    assert.equal(asset.latest_event_id,receipt.id);
    assert.ok(receipt.actor_id && receipt.actor_id !== sourcePrincipal.userId);
  }
  const nextWorkspace = await newWorkspace();
  await transfer(destination,nextWorkspace);
  const secondSwap = (await get('/asset-swaps',nextWorkspace)).items[0];
  assert.equal(secondSwap.returnDuty.reason,writeOffReason);
  assert.equal(secondSwap.returnDuty.replacementSerial,'ARCHIVE-SWAP-NEW');

  await post('/adoption/erase',{identity:member.id});
  const db = await database();
  for (const event of [received.custodyEventId,writtenOff.custodyEventId]) {
    const row = await db.prepare('SELECT evidence FROM work_custody WHERE workspace_id=? AND id=?')
      .bind(sourcePrincipal.workspaceId,event).first();
    assert.equal(row.evidence,'[erased]');
  }
  const afterErasure = (await get('/asset-swaps')).items.find(item => item.id === pickup.id);
  assert.equal(afterErasure.returnDuty.reason,'[erased]');
  console.log('PASS ASSET-011 swap archive round trip, inert approval, tenant isolation and custody erasure');
}

const trackingNumber = "PORTABLE-TRACK-017";
const deliveryException = "Portable carrier exception";
const serial = "PORTABLE-JOINER-LAPTOP";

export async function joinerDeliveryArchiveChecks(ok, request, auth, owner) {
  async function tenantOwner() {
    const { email } = await ok("/fixtures/tenant", "POST", {}, owner);
    return auth(await request("/login", "POST", { email, password: "destination secure password" }));
  }
  const source = await tenantOwner();
  const destination = await tenantOwner();
  const at = new Date().toISOString();
  const person = await ok("/people", "POST", {
    name: "Portable new hire", source: "portable-hr", sourceId: "portable-new-hire", effectiveAt: at, observedAt: at,
  }, source, 201);
  const asset = await ok("/assets", "POST", { serial, source: "Portable IT inventory" }, source, 201);
  const { principal } = await ok("/session", "GET", undefined, source);
  const { lifecycleId } = await ok("/lifecycle", "POST", {
    personId: person.id, kind: "join", effectiveAt: at, timezone: "UTC",
    source: "portable-hr", sourceRevision: 1, retained: [], added: [], removed: [],
    deviceIds: [asset.id], ownerId: principal.userId,
  }, source, 201);
  const { deliveries: [duty] } = await ok(`/lifecycle/${lifecycleId}`, "GET", undefined, source);
  const assetCommand = (command, revision, personId) => ok(`/assets/${asset.id}/commands`, "POST", {
    command, revision, personId, evidence: "Portable custody observation",
  }, source);
  const assignment = await assetCommand("assign", 1, person.id);
  const tracked = await ok(`/lifecycle/device-deliveries/${duty.id}/tracking`, "POST", {
    revision: duty.revision, trackingNumber, deliveryException,
  }, source);
  const receipt = await assetCommand("receive", assignment.revision);
  await ok(`/obligations/${duty.id}/physical`, "POST", {
    revision: tracked.revision, custodyEventId: receipt.custodyEventId,
  }, source);

  async function archive(idempotencyKey) {
    const { id } = await ok("/exports", "POST", { idempotencyKey }, source, 201);
    for (let attempt = 0; attempt < 30; attempt++) {
      const manifest = await ok(`/exports/${id}/advance`, "POST", {}, source);
      if (manifest.state !== "ready") continue;
      const payloads = new Map();
      for (const { ordinal } of manifest.chunks) {
        const response = await request(`/exports/${id}/chunks/${ordinal}`, "GET", undefined, source);
        assert.equal(response.status, 200);
        payloads.set(ordinal, Buffer.from(await response.arrayBuffer()));
      }
      return { manifest, payloads };
    }
    assert.fail("Joiner delivery archive never became ready");
  }

  async function restore({ manifest, payloads }, target) {
    const imported = await ok("/imports", "POST", { manifest, idempotencyKey: "joiner-delivery" }, target, 201);
    for (const [ordinal, payload] of payloads)
      await ok(`/imports/${imported.id}/chunks/${ordinal}`, "PUT", payload, target, 200, true);
    const report = await ok(`/imports/${imported.id}/dry-run`, "POST", {}, target);
    assert.equal(report.unresolvedReferences, 0, JSON.stringify(report));
    for (let attempt = 0; attempt < 30; attempt++) {
      const result = await ok(`/imports/${imported.id}/resume`, "POST", { acceptSemanticLoss: true }, target);
      if (result.state !== "applying") return result;
    }
    assert.fail("Joiner delivery import never completed");
  }

  const snapshot = await archive("joiner-delivery");
  assert.equal((await restore(snapshot, destination)).state, "restored");

  const { items: [restored] } = await ok("/lifecycle/device-deliveries", "GET", undefined, destination);
  assert.equal(restored.serial, serial);
  assert.equal(restored.recipient, "Portable new hire");
  assert.equal(restored.trackingNumber, trackingNumber);
  assert.equal(restored.deliveryException, deliveryException);
  assert.equal(restored.state, "verified");
  assert.ok(restored.receivedAt);
  assert.notEqual(restored.assetId, asset.id);
  assert.notEqual(restored.receiptId, receipt.custodyEventId);
  const { items: assets } = await ok("/assets", "GET", undefined, destination);
  assert.equal(assets.find(item => item.id === restored.assetId)?.latest_event_id, restored.receiptId);
  const history = await ok(`/assets/${restored.assetId}/history`, "GET", undefined, destination);
  assert.equal(history.items.find(item => item.id === restored.receiptId)?.kind, "receive");
  assert.equal((await request(`/assets/${asset.id}/history`, "GET", undefined, destination)).status, 404);

  const invalid = { manifest: structuredClone(snapshot.manifest), payloads: new Map(snapshot.payloads) };
  const deliveryChunk = invalid.manifest.chunks.find(({ kind, ordinal }) => kind === "records" &&
    JSON.parse(invalid.payloads.get(ordinal)).some(({ table, key }) => table === "work_obligations" && key === duty.id));
  assert.ok(deliveryChunk);
  const records = JSON.parse(invalid.payloads.get(deliveryChunk.ordinal));
  records.find(record => record.table === "work_obligations" && record.key === duty.id).row.delivery_receipt_id = assignment.custodyEventId;
  const edited = Buffer.from(JSON.stringify(records));
  deliveryChunk.size = edited.length;
  deliveryChunk.sha256 = createHash("sha256").update(edited).digest("hex");
  invalid.payloads.set(deliveryChunk.ordinal, edited);
  const invalidDestination = await tenantOwner();
  const rejected = await restore(invalid, invalidDestination);
  assert.equal(rejected.state, "history_only");
  assert.ok(rejected.target.some(row => row.table_name === "work_obligations" && row.state === "quarantined" && row.count === 1));
  assert.deepEqual((await ok("/lifecycle/device-deliveries", "GET", undefined, invalidDestination)).items, []);

  await ok("/adoption/erase", "POST", { identity: person.id }, source);
  const { payloads: erased } = await archive("erased-joiner-delivery");
  for (const bytes of erased.values()) {
    assert.ok(!bytes.includes(trackingNumber));
    assert.ok(!bytes.includes(deliveryException));
  }
  console.log("PASS LIFE-004: the native archive restores tracking, exception, and linked custody in a new workspace; erased shipment text stays absent");
}
