import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isLoopbackHost } from '../../src/modules/operator-auth/loopback.mjs';

const bucketSnapshot=async bucket=>{
  const keys=[];let cursor;
  do{const page=await bucket.list({cursor,include:['customMetadata','httpMetadata']});for(const o of page.objects)keys.push(`${o.key}:${o.size}:${o.etag}`);cursor=page.truncated?page.cursor:undefined;}while(cursor);
  return keys.sort();
};

export async function assetCustodyChecks(api, personId, attachments) {
  const created=await api('/assets',{serial:'NORTHSTAR-MBP-2026-42',source:'Purchase order PO-1042',location:'Denver stockroom',procured:true});
  assert.equal(created.status,201,JSON.stringify(created));
  const path=`/assets/${created.value.id}/commands`, history=`/assets/${created.value.id}/history`;
  let revision=1;
  const command=async (command,extra={})=>{
    const result=await api(path,{revision,command,evidence:`IT physical ${command} receipt`,...extra});
    assert.equal(result.status,200,JSON.stringify(result));revision=result.value.revision;return result.value;
  };
  assert.equal((await api(path,{revision,command:'assign',personId,evidence:'Not received'})).status,422);
  assert.equal((await command('receive')).state,'stock');
  await command('assign',{personId});
  await command('receive',{personId});
  const certificate={certificatePartner:'Front Range ITAD',certificateStandard:'R2v3',certificateReference:'https://records.example.test/itad/PO-1042.pdf'};
  assert.equal((await api(path,{revision,command:'dispose',evidence:'Unsafe',...certificate})).status,422,'ASSET-004 refuses disposal while assigned even with a certificate');
  await command('repair');
  assert.equal((await api(path,{revision,command:'dispose',evidence:'Repair does not clear assignment',...certificate})).status,422);
  await command('return',{personId});
  await command('loan',{personId});
  await command('receive',{personId});
  await command('return',{personId});
  await command('repair');
  await command('receive');
  await command('retire');
  assert.equal((await api(path,{revision,command:'dispose',evidence:'No certificate'})).status,422,'ASSET-004 requires the partner certificate');
  assert.equal((await api(path,{revision,command:'dispose',evidence:'Wrong standard',...certificate,certificateStandard:'ISO 9001'})).status,422);
  assert.equal((await api(path,{revision,command:'dispose',evidence:'Unsafe reference',...certificate,certificateReference:'javascript:alert(1)'})).status,422);
  const before=await bucketSnapshot(attachments);
  await attachments.put('asset-004-probe',new Uint8Array([1]));
  assert.notDeepEqual(await bucketSnapshot(attachments),before,'ASSET-004 the bucket inspection sees an added object');
  await attachments.delete('asset-004-probe');
  assert.deepEqual(await bucketSnapshot(attachments),before);
  const disposal=await command('dispose',certificate);
  assert.equal(disposal.state,'disposed');
  assert.deepEqual(await bucketSnapshot(attachments),before,'ASSET-004 a certificate reference alone adds no object to the attachments bucket');
  assert.equal((await api(path,{revision:revision-1,command:'dispose',evidence:'Stale replay',...certificate})).status,422);
  const result=await api(history);
  assert.equal(result.status,200);
  assert.equal(result.value.asset.serial,'NORTHSTAR-MBP-2026-42');
  assert.deepEqual(result.value.items.map(e=>e.kind),['procure','receive','assign','receive','repair','return','loan','receive','return','repair','receive','retire','dispose']);
  assert.ok(result.value.items.every(e=>e.actor_id==='owner'&&e.created_at&&e.evidence),'ASSET-004 every receipt remains attributed');
  assert.deepEqual(result.value.items.at(-1).certificate,{partner:certificate.certificatePartner,standard:certificate.certificateStandard,reference:certificate.certificateReference});
  const disposed=result.value.items.at(-1);
  assert.deepEqual([disposed.actor_id,disposed.kind,disposed.evidence,Number.isNaN(Date.parse(disposed.created_at))],['owner','dispose','IT physical dispose receipt',false],'ASSET-004 the reopened disposal receipt keeps operator and timestamp beside the reference');
  assert.deepEqual(Object.keys(disposed.certificate).sort(),['partner','reference','standard'],'ASSET-004 the stored certificate is the reference, partner and standard only: no document bytes, name or hash');
  assert.deepEqual(await bucketSnapshot(attachments),before,'ASSET-004 reopening the history still leaves the attachments bucket unchanged');
  const assignments=result.value.events.filter(e=>e.changes.some(c=>c.field==='personId'&&c.after===personId));
  assert.equal(assignments.length,2,'DESK-017 physical assignment and loan preserve original person transitions');
  assert.deepEqual(assignments[0].changes.find(c=>c.field==='personId'),{field:'personId',before:null,after:personId});
  const returned=result.value.events.find(e=>e.changes.some(c=>c.field==='state'&&c.before==='repair'&&c.after==='returned'));
  assert.deepEqual(returned.changes.find(c=>c.field==='personId'),{field:'personId',before:personId,after:null});
  assert.ok(result.value.events.every(e=>e.actor&&e.at&&e.changes.length),'DESK-017 every successful custody mutation has attributed original fields');
  assert.equal(result.value.events.length,result.value.items.length,'DESK-017 refused commands and stale replays append no event');

  assert.equal((await api(history,undefined,{'x-workspace':'b'})).status,404);
  assert.equal((await api(history,undefined,{'x-user':'employee','x-roles':'["employee"]'})).status,403);
  assert.equal((await api(history,undefined,{'x-user':'employee','x-roles':'["owner"]'})).status,403);
  console.log('PASS ASSET-004 procurement, physical receipts, assignment/repair/return, loan, retirement, required ITAD certificate and serial history');
}

export async function assetTagLookupChecks(api, db) {
  const tag = "TAG-LAPTOP+042";
  const serial = "TAG-TEST-SERIAL";
  const asset = await api("/assets", { serial, assetTag: tag, source: "Stock receipt" });
  assert.equal(asset.status, 201);
  const lookup = (value, headers) => api(`/assets/lookup?${new URLSearchParams({ tag: value })}`, undefined, headers);
  const found = await lookup(`  ${tag}  `);
  assert.equal(found.status, 200);
  assert.deepEqual(found.value, { id: asset.value.id });
  assert.equal(found.headers.get("cache-control"), "private, no-store");
  assert.equal((await lookup(tag, { "x-user": "employee", "x-roles": '["owner"]' })).status, 403);
  assert.equal((await lookup(" ")).status, 400);
  assert.equal((await lookup("A".repeat(201))).status, 400);
  const missing = await lookup("UNKNOWN-TAG");
  assert.equal(missing.status, 404);
  for (const unrelated of [tag.toLowerCase(), tag.slice(0, -1), serial, "' OR 1=1 --"]) {
    const result = await lookup(unrelated);
    assert.equal(result.status, missing.status);
    assert.deepEqual(result.value, missing.value);
  }
  assert.equal((await api("/assets", { serial: serial + "-2", assetTag: tag, source: "Stock receipt" })).status, 201);
  const duplicate = await lookup(tag);
  assert.equal(duplicate.status, missing.status);
  assert.deepEqual(duplicate.value, missing.value);
  const reads = await db.prepare("SELECT workspace_id,actor_id,target,detail_json FROM audit_events WHERE action='work.asset_tag_lookup'").all();
  assert.deepEqual(reads.results, [{ workspace_id: "a", actor_id: "owner", target: asset.value.id, detail_json: "{}" }]);
  console.log("PASS CHANNEL-005 exact asset tag lookup, current roles, input bounds and indistinguishable misses");
}

export async function assetAuditChecks(api, personId) {
  const ok=(response,status=200)=>{assert.equal(response.status,status,'ASSET-010 '+JSON.stringify(response.value));return response.value;};
  const tags=[];
  for (let n=1;n<=20;n++) {
    const tag=`DEN-AUD-${String(n).padStart(3,'0')}`;tags.push(tag);
    ok(await api('/assets',{serial:`AUDIT-SERIAL-${n}`,assetTag:tag,source:'Denver stocktake sheet',location:n%2 ? 'Denver stock room' : ' denver  STOCK room '}),201);
  }
  const assigned=ok(await api('/assets',{serial:'AUDIT-ASSIGNED-1',assetTag:'DEN-AUD-ASSIGNED',source:'Denver stocktake sheet',location:'Denver stock room'}),201);
  ok(await api(`/assets/${assigned.id}/commands`,{revision:1,command:'assign',personId,evidence:'Desk handoff receipt'}));
  const elsewhere=ok(await api('/assets',{serial:'AUDIT-BOULDER-1',assetTag:'BLD-AUD-001',source:'Boulder stocktake',location:'Boulder office'}),201);
  assert.equal((await api('/asset-audits',{location:'Denver stock room'},{'x-user':'employee','x-roles':'["employee"]'})).status,403,'ASSET-010 employees cannot audit');
  assert.equal((await api('/asset-audits',{location:'Empty closet'})).status,422,'ASSET-010 an audit needs expected devices');
  const audit=ok(await api('/asset-audits',{location:'Denver stock room'}),201);
  assert.equal(audit.expected.length,20,'ASSET-010 expected = the 20 shelf devices at the location; the assigned device is with its person');
  assert.ok(!audit.expected.some(e=>e.assetId===assigned.id));
  assert.equal((await api('/asset-audits',{location:'DENVER STOCK ROOM'})).status,409,'ASSET-010 one open audit per location');
  for (const tag of tags.slice(0,18)) assert.equal(ok(await api(`/asset-audits/${audit.id}/scans`,{code:tag.toLowerCase()})).outcome,'found');
  const repeat=ok(await api(`/asset-audits/${audit.id}/scans`,{code:tags[0]}));
  assert.equal(repeat.repeat,true,'ASSET-010 a repeat scan counts once');
  const stray=ok(await api(`/asset-audits/${audit.id}/scans`,{code:'BLD-AUD-001'}));
  assert.deepEqual([stray.outcome,stray.recordedLocation],['elsewhere','Boulder office'],'ASSET-010 a device recorded elsewhere is reported, not counted');
  assert.equal(ok(await api(`/asset-audits/${audit.id}/scans`,{code:'NO-SUCH-TAG'})).outcome,'unknown');
  assert.equal((await api(`/asset-audits/${audit.id}`,undefined,{'x-workspace':'b'})).status,404,'ASSET-010 audits stay in their workspace');
  assert.equal((await api(`/asset-audits/${audit.id}/complete`,{revision:audit.revision+1})).status,409,'ASSET-010 completion needs the current revision');
  const done=ok(await api(`/asset-audits/${audit.id}/complete`,{revision:audit.revision}));
  assert.equal(done.state,'completed');
  assert.deepEqual([done.expected.length,done.found.length,done.missing.length],[20,18,2],'ASSET-010 scan 18 of 20 expected devices');
  assert.deepEqual(done.missing.map(e=>e.assetTag),tags.slice(18),'ASSET-010 reconciliation names the two missing devices');
  assert.deepEqual(done.unexpected.map(s=>s.outcome).sort(),['elsewhere','unknown']);
  for (const missing of done.missing) {
    assert.ok(missing.followUpWorkId,'ASSET-010 each missing device opens a follow-up task');
    const work=ok(await api(`/work/${missing.followUpWorkId}`));
    assert.equal(work.work.title,`Find missing device ${missing.assetTag} (${missing.serial})`);
    const linked=ok(await api(`/work-links?kind=asset&targetId=${missing.assetId}`));
    assert.ok(linked.items.some(i=>i.id===missing.followUpWorkId),'ASSET-010 the follow-up is linked to its device');
  }
  assert.equal(ok(await api(`/work-links?kind=asset&targetId=${done.found[0].assetId}`)).items.length,0,'ASSET-010 found devices open no follow-up');
  // A completed audit is immutable: missing, previously found and unknown codes are all refused and the record rereads unchanged.
  const sealed=ok(await api(`/asset-audits/${audit.id}`));
  assert.equal(sealed.state,'completed');
  assert.ok(sealed.completed_by&&sealed.completed_at&&sealed.revision>audit.revision,'ASSET-010 completion records its actor, time and revision');
  for (const code of [tags[18],tags[19].toLowerCase(),tags[0],tags[17].toLowerCase(),'BLD-AUD-001','NO-SUCH-TAG-AFTER-COMPLETION']) {
    const refused=await api(`/asset-audits/${audit.id}/scans`,{code});
    assert.equal(refused.status,409,`ASSET-010 a completed audit takes no scan of ${code}`);
    assert.equal(refused.value.code,'audit_completed');
  }
  assert.deepEqual(ok(await api(`/asset-audits/${audit.id}`)),sealed,'ASSET-010 scans, reconciliation, completion actor, time, revision and follow-up identities are unchanged by refused scans');
  assert.deepEqual(ok(await api(`/asset-audits/${audit.id}`)).missing.map(m=>[m.assetId,m.followUpWorkId]),done.missing.map(m=>[m.assetId,m.followUpWorkId]));
  for (const missing of done.missing) assert.equal(ok(await api(`/work-links?kind=asset&targetId=${missing.assetId}`)).items.filter(i=>i.id===missing.followUpWorkId).length,1,'ASSET-010 refused scans open no second follow-up');
  assert.equal((await api(`/asset-audits/${audit.id}/complete`,{revision:done.revision})).status,409,'ASSET-010 completion opens follow-ups once');
  assert.deepEqual(ok(await api(`/asset-audits/${audit.id}`)),sealed,'ASSET-010 a refused second completion leaves the audit unchanged');
  assert.equal(ok(await api('/asset-audits')).items[0].id,audit.id);
  assert.ok(elsewhere.id);
  console.log('PASS ASSET-010 Denver stock room audit: 18 of 20 expected devices scanned, stray and unknown scans reported, two missing devices open linked follow-up tasks');
}

export async function assetStockChecks(api, personId) {
  const ok=(response,status=200)=>{assert.equal(response.status,status,'ASSET-005 '+JSON.stringify(response.value));return response.value;};
  const monitors={location:'Denver stock room',item:'27-inch monitor',kind:'accessory',onHand:2,threshold:0,reorderQuantity:10,unitCents:24999,buyer:'CDW'};
  assert.equal((await api('/stock-lines',monitors,{'x-user':'employee','x-roles':'["employee"]'})).status,403,'ASSET-005 employees cannot keep stock');
  assert.equal((await api('/stock-lines',{...monitors,buyer:'Amazon'})).status,422,'ASSET-005 the buyer is Purse or a named vendor');
  assert.equal((await api('/stock-lines',{...monitors,unitCents:249.99})).status,422,'ASSET-005 the unit estimate is whole USD cents');
  const line=ok(await api('/stock-lines',monitors),201);
  assert.equal((await api('/stock-lines',{...monitors,location:' denver  STOCK room ',item:'27-INCH MONITOR'})).status,409,'ASSET-005 one line per item per location');
  const laptops=ok(await api('/stock-lines',{location:'Denver stock room',item:'MacBook Pro 14',kind:'device',onHand:6,threshold:2,reorderQuantity:4,unitCents:199900,buyer:'Apple Business'}),201);
  const allocate=(target,body)=>api(`/stock-lines/${target.id}/allocate`,{revision:target.revision,quantity:1,personId,evidence:'Desk handoff signed by the employee',...body});
  assert.equal((await allocate(line,{personId:'no-such-person'})).status,422,'ASSET-005 allocation needs an active person');
  assert.equal((await allocate(line,{quantity:3})).status,409,'ASSET-005 allocation cannot exceed the count');
  assert.equal((await allocate(line,{revision:line.revision+1})).status,409,'ASSET-005 allocation needs the current revision');
  const first=ok(await allocate(line));
  assert.deepEqual([first.line.on_hand,first.purchaseRaised],[1,null],'ASSET-005 one spare monitor left: above the threshold, nothing raised');
  const last=ok(await allocate(first.line));
  assert.equal(last.line.on_hand,0,'ASSET-005 the last two spare monitors in Denver are allocated');
  assert.ok(last.purchaseRaised,'ASSET-005 reaching the threshold raises a purchase request');
  const raised=last.line.openPurchase;
  assert.deepEqual([raised.id,raised.state,raised.quantity,raised.unit_cents,raised.estimate_cents,raised.buyer,raised.sent],[last.purchaseRaised,'raised',10,24999,249990,'CDW',false],
    'ASSET-005 the request carries quantity 10 and a USD estimate of 10 x $249.99, addressed to the buyer and not sent');
  assert.equal((await allocate(last.line)).status,409,'ASSET-005 an empty line allocates nothing');
  const lap1=ok(await allocate(laptops,{quantity:3}));
  assert.equal(lap1.purchaseRaised,null,'ASSET-005 6 - 3 = 3 MacBooks stays above a threshold of 2');
  const lap2=ok(await allocate(lap1.line));
  assert.ok(lap2.purchaseRaised,'ASSET-005 the threshold is inclusive: 2 on hand at a threshold of 2 raises');
  const lap3=ok(await allocate(lap2.line));
  assert.equal(lap3.purchaseRaised,null,'ASSET-005 a line with an open request raises no second one');
  assert.equal(ok(await api(`/stock-lines/${laptops.id}`)).purchases.length,1);
  assert.equal((await api(`/stock-purchases/${raised.id}/receive`,{evidence:'Packing slip'})).status,409,'ASSET-005 receive only what was ordered');
  assert.equal((await api(`/stock-purchases/${raised.id}/order`,{orderReference:'CDW-PO-1'},{'x-user':'employee','x-roles':'["employee"]'})).status,403);
  assert.equal((await api(`/stock-purchases/${raised.id}/order`,{orderReference:'CDW-PO-1'},{'x-workspace':'b'})).status,404,'ASSET-005 purchase requests stay in their workspace');
  const ordered=ok(await api(`/stock-purchases/${raised.id}/order`,{orderReference:'CDW-PO-88123'}));
  assert.deepEqual([ordered.openPurchase.state,ordered.openPurchase.order_reference,ordered.openPurchase.sent],['ordered','CDW-PO-88123',false],'ASSET-005 the order is recorded with the buyer reference');
  assert.equal((await api(`/stock-purchases/${raised.id}/order`,{orderReference:'again'})).status,409);
  const stocked=ok(await api(`/stock-purchases/${raised.id}/receive`,{evidence:'CDW packing slip 88123, 10 monitors'}));
  assert.deepEqual([stocked.on_hand,stocked.openPurchase,stocked.purchases[0].state],[10,null,'received'],'ASSET-005 receipt adds the ordered quantity to the count');
  assert.deepEqual(stocked.movements.map(m=>[m.kind,m.quantity]),[['receive',10],['allocate',-1],['allocate',-1]],'ASSET-005 every movement is kept');
  const cancelled=ok(await api(`/stock-purchases/${lap2.purchaseRaised}/cancel`,{reason:'Laptop refresh moved to next quarter'}));
  assert.deepEqual([cancelled.purchases[0].state,cancelled.purchases[0].reason,cancelled.openPurchase],['cancelled','Laptop refresh moved to next quarter',null]);
  const lap4=ok(await allocate(cancelled));
  assert.ok(lap4.purchaseRaised,'ASSET-005 after a cancellation the next allocation at or below the threshold raises a new request');
  const listed=ok(await api('/stock-lines')).items.map(l=>l.item);
  assert.deepEqual(listed,['27-inch monitor','MacBook Pro 14']);
  assert.equal((await api('/stock-lines',undefined,{'x-workspace':'b'})).status,404,'ASSET-005 stock stays in its workspace');
  console.log('PASS ASSET-005 Denver stock room: allocating the last two spare monitors raises one CDW purchase request for 10 at $2,499.90, not sent; ordered with a reference, received into stock; inclusive threshold, one open request per line, cancel and re-raise');
}

// With LINEN_TEST_PURSE_ORIGIN set, proxy the same test to a disposable local
// Purse. Otherwise exercise Linen over HTTP with a fixture for the Purse door.
export async function startPurseEndpoint({ actual = false, loseFirst = false } = {}) {
  const env = process.env;
  const upstream = actual && env.LINEN_TEST_PURSE_ORIGIN;
  if (upstream) {
    const url = new URL(upstream);
    assert.equal(url.origin, upstream);
    assert.ok(isLoopbackHost(url.hostname), 'Use a disposable loopback Purse instance');
  }
  const location = upstream ? env.LINEN_TEST_PURSE_LOCATION : 'Denver Purse stock room';
  const config = upstream ? {
    token: env.LINEN_TEST_PURSE_TOKEN,
    supplier: env.LINEN_TEST_PURSE_SUPPLIER,
    costCentre: env.LINEN_TEST_PURSE_COST_CENTRE,
    category: env.LINEN_TEST_PURSE_CATEGORY,
    project: env.LINEN_TEST_PURSE_PROJECT,
    terms: env.LINEN_TEST_PURSE_TERMS,
  } : { token: randomUUID(), supplier: 'supplier-1', costCentre: 'IT', category: 'Hardware', project: 'Operations', terms: 'Net 30' };
  assert.ok(location && Object.values(config).every(Boolean), 'Provide the local Purse token and its purchasing codes');
  const path = '/api/purse/integration/requests';
  const drafts = new Map(), attempts = [], errors = [];
  let drop = loseFirst, reject = false;
  let pause;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, path);
      assert.ok(req.headers.authorization === 'Bearer ' + config.token, 'Expected the configured bearer');
      const key = req.headers['idempotency-key'];
      assert.match(key, /^linen-stock-[a-f0-9-]+$/);
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      if (reject) {
        reject = false;
        res.writeHead(422).end();
        return;
      }
      let result;
      if (upstream) {
        const response = await fetch(upstream + path, {
          method: 'POST', redirect: 'manual',
          headers: { authorization: req.headers.authorization, 'content-type': 'application/json', 'idempotency-key': key },
          body,
        });
        assert.equal(response.status, 200, 'Local Purse accepts the complete draft');
        result = await response.json();
      } else {
        const prior = drafts.get(key);
        if (prior) assert.equal(body, prior.body, 'A Purse replay must use identical bytes');
        const draft = prior?.draft ?? {
          ...input, id: randomUUID(), status: 'draft',
          totalMinor: input.lines.reduce((total, line) => total + Number(line.quantity) * line.unitMinor, 0),
        };
        result = { request: draft, duplicate: Boolean(prior) };
      }
      if (!result.duplicate) {
        assert.ok(!drafts.has(key), 'One creation per request identity');
        drafts.set(key, { draft: result.request, body });
      }
      attempts.push({ key, body, ...result });
      if (pause) {
        const current = pause;
        pause = undefined;
        current.arrived();
        await current.resume;
      }
      if (drop) {
        drop = false;
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) {
      errors.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    config: { ...config, origin: `http://127.0.0.1:${server.address().port}` },
    location, attempts, drafts, errors, actual: Boolean(upstream),
    dropNextResponse() { drop = true; },
    rejectNextRequest() { reject = true; },
    pauseNextResponse() {
      let resume, arrived;
      const received = new Promise(resolve => { arrived = resolve; });
      pause = { arrived, resume: new Promise(resolve => { resume = resolve; }) };
      return { received, resume };
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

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
