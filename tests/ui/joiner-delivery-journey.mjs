import assert from "node:assert/strict";
import { action, apiFor, signIn } from "./connected-helpers.mjs";
import { captureJourney } from "./viewport-evidence.mjs";

export async function joinerDeliveryJourney(page, api, personId, out) {
  const base = new URL(page.url()).origin;
  const email = "linen-delivery-it@example.test", password = "Fixture-Linen-Delivery-2026";
  const operator = await api("/members", { name: "Delivery technician", email, password, roles: ["operator"] });
  const laptop = await api("/assets", { serial: "BROWSER-JOINER-LAPTOP", source: "IT inventory fixture" });
  const other = await api("/assets", { serial: "BROWSER-OTHER-LAPTOP", source: "IT inventory fixture" });
  const assign = asset => api(`/assets/${asset.id}/commands`, {
    command: "assign", revision: 1, personId, evidence: "New-hire allocation fixture",
  });
  const assignment = await assign(laptop);
  const otherAssignment = await assign(other);
  const warningAt = Date.now() + 86_400_000;
  const lifecycle = await api("/lifecycle", {
    personId, kind: "join", effectiveAt: new Date(warningAt + 2 * 86_400_000).toISOString(), timezone: "UTC",
    source: "browser-laptop-fixture", sourceRevision: 1, retained: [], added: [], removed: [],
    deviceIds: [laptop.id], ownerId: operator.id,
  });
  const path = `/lifecycle/${lifecycle.lifecycleId}`;
  const { deliveries: [delivery] } = await api(path);
  assert.equal(delivery.assetId, laptop.id);

  const context = await page.context().browser().newContext({ timezoneId: "UTC", viewport: { width: 1440, height: 1000 } });
  try {
    const it = await context.newPage();
    await signIn(it, base, email, password);
    const itApi = apiFor(it);
    await assert.rejects(itApi(path), /forbidden/i);
    await it.getByRole("link", { name: "People", exact: true }).click();
    const heading = it.getByRole("heading", { name: "Laptop delivery · BROWSER-JOINER-LAPTOP", exact: true });
    await heading.waitFor();
    await action(it, "Record laptop tracking", {
      trackingNumber: "1Z-LINEN-2042", deliveryException: "Carrier reported a weather delay",
    }, `/lifecycle/device-deliveries/${delivery.id}/tracking`);
    await it.getByText("1Z-LINEN-2042", { exact: true }).waitFor();
    await it.reload();
    await it.getByRole("definition").filter({ hasText: "Carrier reported a weather delay" }).waitFor();

    await it.clock.install({ time: new Date(warningAt - 120_000) });
    await it.clock.pauseAt(new Date(warningAt - 60_000));
    await it.reload();
    await heading.waitFor();
    const warning = it.getByRole("alert").filter({ hasText: "Laptop delivery at risk. A custody receipt is still needed." });
    await it.clock.runFor(59_999);
    assert.equal(await warning.count(), 0, "A shipment one millisecond before T-2 is not flagged");
    await it.clock.runFor(1);
    await warning.waitFor();
    await it.clock.resume();
    await captureJourney(it, { path: `${out}/LIFE-004-at-risk.png`, fullPage: true });

    const receive = (asset, revision) => itApi(`/assets/${asset.id}/commands`, {
      command: "receive", revision, evidence: "New hire confirmed physical possession",
    });
    const otherReceipt = await receive(other, otherAssignment.revision);
    const handoffPath = `/obligations/${delivery.id}/physical`;
    for (const custodyEventId of [assignment.custodyEventId, otherReceipt.custodyEventId]) {
      const failure = await action(it, "Record the physical handoff", { custodyEventId }, handoffPath, "Save", 422);
      assert.equal(failure.error.code, "custody_evidence");
      await warning.waitFor();
    }

    await it.getByRole("link", { name: /Open device custody/ }).click();
    await it.getByRole("heading", { name: "BROWSER-JOINER-LAPTOP", exact: true }).waitFor();
    const receipt = await action(it, "Record a custody change", {
      command: "receive", evidence: "New hire confirmed physical possession",
    }, `/assets/${laptop.id}/commands`);
    await it.getByRole("status").filter({ hasText: "Custody event recorded:" })
      .getByText(receipt.custodyEventId, { exact: true }).waitFor();
    await it.reload();
    const custodyHistory = it.getByText("Serial-level custody history", { exact: true });
    await custodyHistory.click();
    await it.locator("details").filter({ has: custodyHistory }).getByText(receipt.custodyEventId, { exact: true }).waitFor();
    await it.getByRole("link", { name: "People", exact: true }).click();
    await warning.waitFor();
    await action(it, "Record the physical handoff", { custodyEventId: receipt.custodyEventId }, handoffPath);
    await it.getByText(receipt.custodyEventId, { exact: true }).waitFor();
    await warning.waitFor({ state: "hidden" });
    await it.reload();
    await it.getByRole("heading", { name: "Laptop delivery · BROWSER-JOINER-LAPTOP", exact: true }).waitFor();
    await it.getByText(receipt.custodyEventId, { exact: true }).waitFor();
    assert.equal(await warning.count(), 0);
    const after = await api(path);
    assert.equal(after.deliveries[0].state, "verified");
    assert.equal(after.deliveries[0].receiptId, receipt.custodyEventId);
    assert.equal(after.deliveries[0].trackingNumber, "1Z-LINEN-2042");
    assert.ok(after.obligations.some(duty => duty.kind === "identity.create" && duty.state !== "verified"));
    await captureJourney(it, { path: `${out}/LIFE-004-received.png`, fullPage: true });
  } finally {
    await context.close();
  }
  console.log("PASS LIFE-004: assigned IT records tracking and exceptions, and only matching custody clears the T-2 warning");
}
