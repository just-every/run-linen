import assert from 'node:assert/strict';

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
