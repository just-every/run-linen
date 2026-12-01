import assert from 'node:assert/strict';

/** LIFE-007: real public intake/grant/dispatch, with provider evidence at the D1 fixture boundary. */
export async function lifecycleEvidenceChecks(api, db) {
  const time = new Date().toISOString();
  await db.batch([
    db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').bind('life-pack-issuer','pack-issuer@test','Issuer','unused',time),
    db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind('a','life-pack-issuer','["owner"]'),
    db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').bind('life-pack-hr','pack-hr@test','HR','unused',time),
    db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind('a','life-pack-hr','["hr"]'),
    db.prepare('INSERT INTO connections VALUES(?,?,?,?,?,?,?,1,?,?)')
      .bind('life-pack-connection','a','microsoft-graph','Fixture boundary','{}','private-credential-marker','unverified',time,time),
    db.prepare('INSERT INTO connections VALUES(?,?,?,?,?,?,?,1,?,?)')
      .bind('life-pack-verifier','a','workflow-probe','Fixture verifier','{}','private-verifier-marker','active',time,time),
  ]);
  const person = await api('/people', { source:'life-pack', sourceId:'person', name:'Evidence person', effectiveAt:time, observedAt:time });
  assert.equal(person.status,201,JSON.stringify(person));
  const base = { personId:person.value.id, effectiveAt:'2026-01-01T00:00:00Z', timezone:'UTC',
    source:'life-pack', sourceRevision:1, retained:[], added:[], removed:['pack-access'],
    deviceIds:['pack-device'], ownerId:'owner', identityTarget:'pack-person@example.test' };
  const records = {};
  for (const kind of ['join','move','leave']) {
    const result = await api('/lifecycle',{...base,kind,source:`life-pack-${kind}`,added:kind==='leave'?[]:['pack-new-access']});
    assert.equal(result.status,201,JSON.stringify(result));
    records[kind] = result.value;
    const pack = await api(`/lifecycle/${result.value.lifecycleId}/evidence`);
    assert.equal(pack.status,200,JSON.stringify(pack));
    assert.equal(pack.value.lifecycle.kind,kind);
    assert.ok(pack.value.duties.some(d=>d.kind==='access.revoke'));
    assert.ok(pack.value.outstandingDuties.some(d=>d.kind.startsWith('device.')));
  }
  const path = `/lifecycle/${records.leave.lifecycleId}/evidence`;
  await api(`/work/${records.leave.work.id}/messages`,{body:'private-conversation-marker',visibility:'private',sourceMessageId:'pack-private'});
  const duties = (await api(`/lifecycle/${records.leave.lifecycleId}`)).value.obligations;
  const actions = { 'identity.disable':'identity.disable','sessions.revoke':'sessions.revoke','access.revoke':'group.remove' };
  const grants = new Map();
  for (const duty of duties.filter(d=>actions[d.kind])) {
    const result = await api('/test/grant',{principalId:'owner',beneficiaryId:base.personId,
      action:actions[duty.kind],actionVersion:1,target:duty.target,connectionId:'life-pack-connection',
      validFrom:'2026-01-01T00:00:00.000Z',validUntil:'2030-01-01T00:00:00.000Z',maxUses:10}, {'x-user':'life-pack-issuer'});
    assert.equal(result.status,200,JSON.stringify(result));
    grants.set(duty.kind,result.value);
    const bound = await api(`/obligations/${duty.id}/execution`,{action:actions[duty.kind],actionVersion:1,
      target:duty.target,beneficiaryId:base.personId,connectionId:'life-pack-connection',verifierConnectionId:'life-pack-verifier',
      grantId:result.value.id,grantVersion:result.value.version,payload:{password:'synthetic-linen-1'}});
    assert.equal(bound.status,200,JSON.stringify(bound));
  }
  assert.equal((await api('/work/process-due',{})).status,200);
  const dispatched = (await api(path)).value;
  assert.equal(dispatched.effects.length,2,'LIFE-007 public dispatch retains the disable and access effects');
  assert.ok(!dispatched.effects.some(e=>e.action==='sessions.revoke'),'a leave revokes sessions only after its disable is verified (one account fence)');
  assert.ok(dispatched.effects.every(e=>e.created_at && e.grant.id && !e.independentlyVerified));
  const effect = dispatched.effects.find(e=>e.action==='identity.disable');
  const duty = duties.find(d=>d.kind==='identity.disable');
  const observed = new Date().toISOString();
  // Only the test simulates the paid/network boundary. This is not live-provider evidence.
  await db.batch([
    db.prepare("INSERT INTO execution_attempts(id,workspace_id,operation_id,fence,kind,state,started_at,finished_at) VALUES(?,?,?,1,'dispatch','submitted',?,?)")
      .bind('life-pack-attempt','a',effect.id,time,observed),
    db.prepare('INSERT INTO execution_receipts VALUES(?,?,?,?,?,?,?)')
      .bind('life-pack-receipt','a',effect.id,'life-pack-attempt','submitted',204,observed),
    db.prepare('INSERT INTO execution_verifications VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind('life-pack-readback','a',effect.id,1,1,effect.target,base.personId,'effect_verified',
        JSON.stringify({matches:true,present:true,observedAt:observed,secret:'synthetic-linen-2'}),observed),
    db.prepare("UPDATE execution_operations SET state='effect_verified' WHERE id=?").bind(effect.id),
  ]);
  let pack = (await api(path)).value;
  assert.equal(pack.effects.find(e=>e.id===effect.id).independentlyVerified,false,'LIFE-007 readback alone never proves independent verification');
  assert.ok(pack.outstandingDuties.some(d=>d.id===duty.id));
  await db.batch([
    db.prepare('INSERT INTO execution_verifications VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind('life-pack-workflow','a',effect.id,1,1,effect.target,base.personId,'verified',JSON.stringify({
        effect:{matches:true,present:true,observedAt:observed},
        workflow:{observedAt:observed,negativeControl:true,usableWorkflow:true,cohort:['unrelated-private-person'],secret:'synthetic-linen-3'},
      }),observed),
    db.prepare("UPDATE execution_operations SET state='verified' WHERE id=?").bind(effect.id),
    db.prepare("UPDATE work_obligations SET state='verified' WHERE id=?").bind(duty.id),
    // A different workspace's history referencing the same ID must never join into this export.
    db.prepare('INSERT INTO execution_verifications VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind('life-pack-other-tenant','other',effect.id,1,1,'other-tenant-target','other-person','verified','{}',observed),
  ]);
  pack = (await api(path)).value;
  const completed = pack.effects.find(e=>e.id===effect.id);
  assert.equal(completed.independentlyVerified,true);
  assert.equal(completed.attempts[0].started_at,time);
  assert.equal(completed.receipts[0].created_at,observed);
  assert.equal(completed.verifications.length,2);
  assert.ok(!pack.outstandingDuties.some(d=>d.id===duty.id));
  assert.ok(pack.outstandingDuties.some(d=>d.kind==='sessions.revoke'));
  assert.ok(pack.outstandingDuties.some(d=>d.kind==='device.return'));
  assert.equal((await api('/work/process-due',{})).status,200);
  assert.equal((await api(path)).value.effects.filter(e=>e.action==='sessions.revoke').length,1,'the verified disable releases the session revocation');
  const grant = grants.get('identity.disable');
  assert.deepEqual(completed.grant,grant);
  const authority = pack.authority.grants.find(g=>g.id===grant.id && g.version===grant.version);
  assert.equal(authority.issuer_id,'life-pack-issuer');
  assert.equal(authority.principal_id,'owner');
  assert.ok(authority.created_at);
  assert.ok(pack.authority.decisions.some(d=>d.grant_id===grant.id && d.allowed===1 && d.created_at));
  const serialized = JSON.stringify(pack);
  for (const marker of ['private-credential-marker','private-verifier-marker','private-conversation-marker',
    'synthetic-linen-1','synthetic-linen-2','synthetic-linen-3','unrelated-private-person','other-tenant-target'])
    assert.ok(!serialized.includes(marker),`LIFE-007 excludes restricted content: ${marker}`);
  assert.equal((await api(path,undefined,{'x-user':'life-pack-hr','x-roles':'["hr"]'})).status,200);
  assert.equal((await api(path,undefined,{'x-user':'employee','x-roles':'["owner"]'})).status,403,'LIFE-007 refreshes asserted owner role');
  assert.equal((await api(path,undefined,{'x-user':'employee','x-roles':'["employee"]'})).status,403);
  assert.equal((await api(path,undefined,{'x-workspace':'other'})).status,404);
  await db.prepare("UPDATE memberships SET roles_json='[\"employee\"]' WHERE workspace_id='a' AND user_id='life-pack-hr'").run();
  assert.equal((await api(path,undefined,{'x-user':'life-pack-hr','x-roles':'["hr"]'})).status,403);
  await db.prepare('INSERT INTO work_erasure VALUES(?,?,?)').bind('a',base.personId,observed).run();
  assert.equal((await api(path)).status,404,'LIFE-007 retained execution records cannot restore erased personal evidence');
  console.log('PASS LIFE-007 join/move/leave export, exact authority, timestamps, fixture verification history, outstanding duties and tenant/privacy');
}

export async function joinerDeliveryChecks(api, db) {
  const workspace = "joiner-delivery-other-workspace";
  await db.batch([
    db.prepare("INSERT INTO workspaces VALUES(?,?,?)").bind(workspace, "Other company", "2026-01-01"),
    db.prepare("INSERT INTO memberships VALUES(?,?,?,1)").bind(workspace, "owner", '["owner"]'),
    ...["delivery-it", "other-it"].flatMap(user => [
      db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").bind(user, `${user}@example.test`, user, "unused", "2026-01-01"),
      db.prepare("INSERT INTO memberships VALUES(?,?,?,1)").bind("a", user, '["operator"]'),
    ]),
  ]);
  const asOperator = user => ({ "x-user": user, "x-roles": '["operator"]' });
  const assigned = asOperator("delivery-it"), other = asOperator("other-it");
  const outside = { "x-workspace": workspace };
  const now = new Date().toISOString();
  async function ok(path, body, headers, status = body ? 201 : 200) {
    const response = await api(path, body, headers);
    assert.equal(response.status, status, JSON.stringify(response.value));
    return response.value;
  }
  const person = await ok("/people", {
    name: "Laptop test hire", source: "test-hr", sourceId: "laptop-test-hire", effectiveAt: now, observedAt: now,
  });
  const asset = await ok("/assets", { serial: "JOINER-TRACKING-1", source: "test IT stock" });
  const lifecycle = await ok("/lifecycle", {
    personId: person.id, kind: "join", timezone: "UTC", effectiveAt: now, source: "test-hr",
    sourceRevision: 1, retained: [], added: [], removed: [], deviceIds: [asset.id], ownerId: "delivery-it",
  });
  const list = "/lifecycle/device-deliveries";
  const { items: [duty] } = await ok(list, undefined, assigned);
  assert.equal(duty.assetId, asset.id);
  assert.deepEqual((await ok(list, undefined, other)).items, [], "Unassigned operators cannot see the duty");
  assert.deepEqual((await ok(list, undefined, outside)).items, [], "The other company cannot see the duty");
  assert.equal((await api(`/lifecycle/${lifecycle.lifecycleId}`, undefined, assigned)).status, 403);
  const tracking = `${list}/${duty.id}/tracking`;
  const handoff = `/obligations/${duty.id}/physical`;
  const update = { revision: duty.revision, trackingNumber: "TEST-TRACK-17", deliveryException: "Held for pickup" };
  assert.equal((await api(tracking, update, assigned)).status, 422, "Tracking requires the device assignment");
  const assetCommand = (command, revision, personId) => ok(`/assets/${asset.id}/commands`, {
    command, revision, personId, evidence: "Test custody observation",
  }, assigned, 200);
  const otherPerson = await ok("/people", {
    name: "Different laptop recipient", source: "test-hr", sourceId: "laptop-other-recipient", effectiveAt: now, observedAt: now,
  });
  const otherAssignment = await assetCommand("assign", 1, otherPerson.id);
  const otherReceipt = await assetCommand("receive", otherAssignment.revision);
  assert.equal((await api(handoff, { revision: duty.revision, custodyEventId: otherReceipt.custodyEventId }, assigned)).status, 422,
    "Receipt for the right laptop but wrong person is refused");
  const returned = await assetCommand("return", otherReceipt.revision);
  let assignment = await assetCommand("assign", returned.revision, person.id);
  const earlierReceipt = await assetCommand("receive", assignment.revision);
  const returnedAgain = await assetCommand("return", earlierReceipt.revision);
  assignment = await assetCommand("assign", returnedAgain.revision, person.id);
  assert.equal((await api(handoff, { revision: duty.revision, custodyEventId: earlierReceipt.custodyEventId }, assigned)).status, 409,
    "A receipt superseded by return and reassignment is refused");
  assert.equal((await api(tracking, update, other)).status, 404);
  assert.equal((await api(tracking, update, outside)).status, 404);
  assert.equal((await api(tracking, { ...update, revision: duty.revision + 1 }, assigned)).status, 409);
  assert.equal((await api(tracking, { ...update, trackingNumber: { invalid: true } }, assigned)).status, 400);
  const changed = await ok(tracking, update, assigned, 200);
  assert.equal((await api(tracking, { ...update, deliveryException: "Stale write" }, assigned)).status, 409);
  await ok(tracking, { revision: changed.revision, deliveryException: null }, assigned, 200);
  const current = (await ok(list, undefined, assigned)).items[0];
  assert.equal(current.trackingNumber, update.trackingNumber);
  assert.equal(current.deliveryException, null);
  const receipt = await assetCommand("receive", assignment.revision);
  const evidence = { revision: current.revision, custodyEventId: receipt.custodyEventId };
  assert.equal((await api(handoff, evidence, other)).status, 404);
  assert.equal((await api(handoff, evidence, outside)).status, 404);
  assert.equal((await api(handoff, { ...evidence, revision: current.revision + 1 }, assigned)).status, 409);
  const confirmed = await ok(handoff, evidence, assigned, 200);
  assert.equal(confirmed.state, "verified");
  const lifecyclePath = `/lifecycle/${lifecycle.lifecycleId}`;
  const pack = await ok(`${lifecyclePath}/evidence`);
  assert.equal(pack.duties.find(item => item.id === duty.id).delivery_receipt_id, receipt.custodyEventId);
  const newStart = new Date(Date.parse(now) + 7 * 86_400_000).toISOString();
  await ok(`${lifecyclePath}/amend`, { revision: 1, effectiveAt: newStart }, undefined, 200);
  const amended = (await ok(lifecyclePath)).deliveries[0];
  assert.equal(amended.startsAt, newStart, "A confirmed delivery displays the plan's amended start");
  assert.equal(amended.receiptId, receipt.custodyEventId);
}
