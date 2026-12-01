import assert from 'node:assert/strict';
import { startPurseEndpoint } from './purse-endpoint.mjs';

export async function purseStockChecks(api, personId, db) {
  const purse = await startPurseEndpoint({ actual: true });
  const connection = '/stock-purchases/purse';
  const employee = { 'x-user': 'employee', 'x-roles': '["employee"]' };
  const operator = { 'x-user': 'stranger', 'x-roles': '["operator"]' };
  const other = { 'x-workspace': 'purse-other-company' };
  const ok = (response, status = 200) => {
    assert.equal(response.status, status, JSON.stringify(response.value));
    return response.value;
  };
  const create = item => api('/stock-lines', {
    item, location: purse.location, kind: 'accessory', buyer: 'Purse',
    onHand: 2, threshold: 1, reorderQuantity: 10, unitCents: 24999,
  });
  const allocate = line => api(`/stock-lines/${line.id}/allocate`, {
    revision: line.revision, quantity: 1, personId, evidence: 'Monitor handed to the employee',
  });
  const retry = (purchase, headers) => api(`/stock-purchases/${purchase.id}/send`, {}, headers);
  try {
    await db.prepare("UPDATE memberships SET roles_json=? WHERE workspace_id='a' AND user_id='stranger'").bind('["operator"]').run();
    assert.equal((await api(connection, purse.config, employee, 'PUT')).status, 403);
    assert.equal((await api(connection, purse.config, operator, 'PUT')).status, 403);
    assert.equal(ok(await api(connection, undefined, operator)).canConfigure, false);
    assert.equal((await api(connection, { ...purse.config, origin: purse.config.origin + '/path' }, {}, 'PUT')).status, 422);
    assert.equal((await api(connection, { ...purse.config, origin: 'https://169.254.169.254' }, {}, 'PUT')).status, 422);
    assert.equal(ok(await api(connection)).configured, false);

    const oldLine = ok(await create('Unconfigured reorder cable'), 201);
    const unsent = ok(await allocate(oldLine)).line.openPurchase;
    assert.equal(unsent.sent, false);
    assert.equal((await retry(unsent)).status, 409);
    assert.equal(purse.attempts.length, 0);

    const saved = ok(await api(connection, purse.config, {}, 'PUT'));
    assert.deepEqual(Object.keys(saved).sort(), ['canConfigure', 'configured', 'origin', 'revision']);
    assert.deepEqual(ok(await api(connection)), saved);
    assert.equal(ok(await api(connection, undefined, other)).configured, false);

    const healthy = ok(await allocate(ok(await create('Spare monitor'), 201))).line.openPurchase;
    assert.equal(healthy.sent, true, 'The threshold allocation sends a draft immediately');
    assert.equal(healthy.purse_reference, purse.attempts[0].request.id);
    assert.equal(healthy.order_reference, null);
    assert.equal(healthy.state, 'raised');

    purse.dropNextResponse();
    const line = ok(await create('USB-C monitor'), 201);
    const allocated = ok(await allocate(line));
    const pending = allocated.line.openPurchase;
    assert.deepEqual([allocated.line.on_hand, pending.sent, pending.purse_unconfirmed, pending.purse_reference], [1, false, true, null]);
    const secondAllocation = ok(await allocate(allocated.line));
    assert.equal(secondAllocation.purchaseRaised, null);
    assert.equal(purse.attempts.length, 2, 'An allocation with an open request does not send again');
    assert.equal((await retry(pending, employee)).status, 403);
    assert.equal((await retry(pending, other)).status, 404);
    const sent = ok(await retry(pending)).openPurchase;
    const [created, replay] = purse.attempts.slice(1);
    assert.equal(created.duplicate, false);
    assert.equal(replay.duplicate, true);
    assert.equal(created.key, replay.key);
    assert.equal(created.body, replay.body);
    assert.deepEqual([created.request.status, created.request.currency, created.request.lines[0].quantity, created.request.lines[0].unitMinor, created.request.totalMinor],
      ['draft', 'USD', '10', 24999, 249990]);
    assert.equal(replay.request.id, created.request.id);
    assert.equal(purse.drafts.size, 2, 'The lost response creates only one additional draft');
    assert.deepEqual([sent.sent, sent.purse_unconfirmed, sent.purse_reference, sent.order_reference], [true, false, created.request.id, null]);
    assert.equal(ok(await api(`/stock-lines/${line.id}`)).openPurchase.purse_reference, created.request.id);
    assert.equal(ok(await retry(pending)).openPurchase.purse_reference, created.request.id);
    assert.equal(purse.attempts.length, 3, 'An already confirmed draft is not sent again');
    const audit = await db.prepare("SELECT action,detail_json FROM audit_events WHERE target=? AND action LIKE 'work.stock_purchase_purse_%' ORDER BY rowid")
      .bind(pending.id).all();
    assert.deepEqual(audit.results.map(row => row.action), [
      'work.stock_purchase_purse_attempt', 'work.stock_purchase_purse_unconfirmed',
      'work.stock_purchase_purse_attempt', 'work.stock_purchase_purse_draft',
    ]);
    assert.deepEqual(JSON.parse(audit.results[0].detail_json), { buyer: 'Purse', currency: 'USD', estimateCents: 249990, recipientCount: 1 });
    if (!purse.actual) {
      purse.rejectNextRequest();
      const rejected = ok(await allocate(ok(await create('Rejected draft cable'), 201))).line.openPurchase;
      assert.deepEqual([rejected.sent, rejected.purse_unconfirmed, rejected.purse_rejected], [false, false, true]);
      assert.equal(purse.drafts.size, 2);
      ok(await api(connection, purse.config, {}, 'PUT'));
      assert.equal(ok(await retry(rejected)).openPurchase.sent, true, 'A definitive refusal allows the connection to be corrected');

      purse.dropNextResponse();
      const unknown = ok(await allocate(ok(await create('Monitor with unknown delivery'), 201))).line.openPurchase;
      assert.equal(unknown.purse_unconfirmed, true);
      ok(await api(connection, purse.config, {}, 'PUT'));
      assert.equal((await retry(unknown)).status, 409, 'A replacement connection cannot replay an unresolved request');
      assert.equal(purse.attempts.length, 5);
      assert.equal(purse.drafts.size, 4);

      const paused = purse.pauseNextResponse();
      const delivery = retry(unsent);
      try {
        await Promise.race([
          paused.received,
          delivery.then(response => { assert.fail(`Delivery finished before reaching Purse: ${response.status}`); }),
        ]);
        assert.equal((await retry(unsent)).status, 409, 'Only one dispatch can hold the purchase');
        assert.equal((await api(`/stock-purchases/${unsent.id}/cancel`, { reason: 'Manual cancellation' })).status, 409);
        assert.equal((await api(`/stock-purchases/${unsent.id}/order`, { orderReference: 'Manual order' })).status, 409);
        assert.equal(purse.attempts.length, 6);
      } finally {
        paused.resume();
        assert.equal(ok(await delivery).openPurchase.sent, true);
      }

      await db.prepare("UPDATE work_stock_purse_connection SET secret_ciphertext='invalid' WHERE generation=?")
        .bind(ok(await api(connection)).revision).run();
      const persisted = ok(await allocate(ok(await create('Stock with unreadable connection'), 201))).line;
      assert.equal(persisted.on_hand, 1, 'A connection failure preserves the completed allocation');
      assert.equal(persisted.openPurchase.sent, false);
      const failed = await retry(persisted.openPurchase);
      assert.equal(failed.status, 503);
      assert.equal(failed.value.code, 'purse_credentials_unavailable');
      assert.equal(purse.attempts.length, 6);
    }
    assert.deepEqual(purse.errors, []);
    console.log(`PASS ASSET-005 Purse ${purse.actual ? 'local instance' : 'HTTP fixture'}: automatic draft, exact replay after loss, one draft and a persisted reference`);
  } finally {
    await purse.close();
    await db.prepare("UPDATE memberships SET roles_json=? WHERE workspace_id='a' AND user_id='stranger'").bind('["employee"]').run();
  }
}
