import assert from "node:assert/strict";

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
