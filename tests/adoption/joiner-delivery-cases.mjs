import assert from "node:assert/strict";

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

  const { manifest, payloads } = await archive("joiner-delivery");
  const imported = await ok("/imports", "POST", { manifest, idempotencyKey: "joiner-delivery" }, destination, 201);
  for (const [ordinal, payload] of payloads)
    await ok(`/imports/${imported.id}/chunks/${ordinal}`, "PUT", payload, destination, 200, true);
  const report = await ok(`/imports/${imported.id}/dry-run`, "POST", {}, destination);
  assert.equal(report.unresolvedReferences, 0, JSON.stringify(report));
  let result;
  for (let attempt = 0; attempt < 30; attempt++) {
    result = await ok(`/imports/${imported.id}/resume`, "POST", { acceptSemanticLoss: true }, destination);
    if (result.state !== "applying") break;
  }
  assert.equal(result.state, "restored");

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

  await ok("/adoption/erase", "POST", { identity: person.id }, source);
  const { payloads: erased } = await archive("erased-joiner-delivery");
  for (const bytes of erased.values()) {
    assert.ok(!bytes.includes(trackingNumber));
    assert.ok(!bytes.includes(deliveryException));
  }
  console.log("PASS LIFE-004: the native archive restores tracking, exception, and linked custody in a new workspace; erased shipment text stays absent");
}
