import assert from 'node:assert/strict';

/** CATALOG-005 through the catalog, conversation, approval, work and execution routes. */
export async function softwareSeatWaitlistChecks({ ok, api, db, future }) {
  const target = 'waitlist-editor';
  const team = await ok('/work-groups', { name: 'Editor support' });
  const catalog = await ok('/catalog', {
    name: 'Editor license', kind: 'software', target, ownerId: 'owner', capacity: 1, requiresManager: true,
    tasks: [{ key: 'follow-up', title: 'Follow up on the editor', groupId: team.id, after: ['automated'], dueHours: 24 }],
  });
  const requester = 'employee';
  const manager = (await db.prepare("SELECT manager_id FROM work_people WHERE member_id=? AND workspace_id='w'")
    .bind(requester).first()).manager_id;
  const submit = async label => {
    const work = await ok('/work', { title: label, body: 'Project editing', deduplicationKey: label }, requester);
    const request = { catalogId: catalog.id, beneficiaryId: requester, purpose: 'Project editing' };
    await ok(`/work/${work.id}/fulfilment`, request, requester);
    return work;
  };
  const approve = async work => {
    const { items } = await ok('/fulfilment-decisions', undefined, manager);
    const decision = items.find(item => item.workId === work.id && item.catalogId === catalog.id);
    assert.ok(decision);
    await ok(`/work/${work.id}/fulfilment/approve`, {
      ...decision, expectedHolderId: decision.holderId, idempotencyKey: `approve-${work.id}`,
    }, manager);
  };
  const progress = async work => (await ok(`/work/${work.id}/conversation`, undefined, requester))
    .progress.find(item => item.title === 'Requested access');
  const duty = async work => (await ok(`/work/${work.id}/obligations`, undefined, requester))
    .items.find(item => item.kind === 'access.grant');
  const reservations = async () => (await db.prepare(`SELECT work_id FROM work_catalog_reservations
    WHERE workspace_id='w' AND catalog_id=? AND released_at IS NULL`).bind(catalog.id).all()).results.map(row => row.work_id);
  const providerWrites = async () => (await db.prepare('SELECT writes FROM test_provider WHERE target=?')
    .bind(target).first())?.writes ?? 0;
  const operations = async () => (await db.prepare(`SELECT p.work_id FROM execution_operations e
    JOIN execution_plans p ON p.workspace_id=e.workspace_id AND p.id=e.plan_id
    WHERE e.workspace_id='w' AND json_extract(e.step_json,'$.target')=?`).bind(target).all()).results.map(row => row.work_id);
  const cancel = work => ok(`/work/${work.id}/commands`, { revision: work.revision, command: 'cancel', reason: 'Editor no longer needed' }, requester);
  const process = () => ok('/work/process-due', {});

  const holder = await submit('Current seat holder');
  assert.deepEqual(await reservations(), [], 'a request awaiting approval consumes no seat');
  await approve(holder);
  await process();
  assert.deepEqual(await reservations(), [holder.id]);
  const unapproved = await submit('Older but still needs a decision');
  const first = await submit('Oldest eligible editor request');
  const second = await submit('Second eligible editor request');
  await approve(second);
  await approve(first);
  const bind = async work => {
    const grant = await ok('/grants', {
      id: `waitlist-${work.id}`, principalId: 'owner', action: 'license.add', actionVersion: 1, target,
      beneficiaryId: 'provider-employee-distinct', localBeneficiaryId: requester, connectionId: 'graph',
      verifierConnectionId: 'probe', validFrom: future(-60000), validUntil: future(86400000), maxUses: 10,
      conditions: { workId: work.id },
    }, manager);
    const mapping = await db.prepare('SELECT mapping_id,mapping_revision,connection_revision FROM execution_grants WHERE workspace_id=? AND id=? AND version=?')
      .bind('w', grant.id, grant.version).first();
    const step = {
      action: 'license.add', actionVersion: 1, target, beneficiaryId: 'provider-employee-distinct', localBeneficiaryId: requester,
      connectionId: 'graph', connectionRevision: mapping.connection_revision, mappingId: mapping.mapping_id,
      mappingRevision: mapping.mapping_revision, grantId: grant.id, grantVersion: grant.version,
      verifierConnectionId: 'probe', verifierConnectionRevision: 1,
    };
    await ok(`/obligations/${(await duty(work)).id}/execution`, step);
    return step;
  };
  const steps = [await bind(first), await bind(second)];
  for (const work of [first, second]) {
    const item = await progress(work);
    assert.equal(item.happened, 'Waiting for a license');
    assert.equal(item.needsAction, false);
    assert.equal((await duty(work)).last_error, 'Waiting for a license');
    const listed = (await ok('/work', undefined, requester)).items.find(row => row.id === work.id);
    assert.equal(listed.progress.find(p => p.title === item.title).state, 'waiting_for_a_license');
  }
  assert.ok((await progress(unapproved)).happened.includes('manager’s decision'));
  assert.equal((await duty(unapproved)).last_error, 'Current scoped manager approval is required');
  assert.equal((await api(`/work/${first.id}/conversation`, undefined, 'owner', 'other')).status, 404);
  for (const [index, work] of [first, second].entries()) {
    const plan = await ok('/plans', {
      workId: work.id, revision: work.revision, steps: [steps[index]], idempotencyKey: `direct-while-waiting-${work.id}`,
    });
    const direct = await api(`/plans/${plan.id}/dispatch`, { expectedRevision: plan.revision });
    assert.equal(direct.value.code, 'software_seat_required', JSON.stringify(direct));
  }
  await process();
  await ok('/execution/process', {});
  assert.deepEqual(await reservations(), [holder.id]);
  assert.deepEqual(await operations(), [], 'neither fully approved waiting request starts fulfillment');
  assert.equal(await providerWrites(), 0);

  await cancel(holder);
  await ok('/work/process-due', {}, 'owner', 'other');
  assert.deepEqual(await reservations(), [], 'processing another company cannot claim the released seat');
  await Promise.all([process(), process()]);
  await ok('/execution/process', {});
  await process();
  assert.deepEqual(await reservations(), [first.id], 'the oldest eligible request owns the only seat after retries');
  assert.deepEqual(await operations(), [first.id], `only the first request starts fulfillment once: ${JSON.stringify(await duty(first))}`);
  assert.equal(await providerWrites(), 1);
  assert.ok((await duty(first)).operation_id);
  assert.equal((await duty(second)).operation_id, null);
  assert.notEqual((await progress(first)).happened, 'Waiting for a license');
  assert.equal((await progress(second)).happened, 'Waiting for a license');

  await cancel(first);
  await process();
  assert.deepEqual(await reservations(), [first.id], 'cancellation after a provider effect cannot free a seat');
  assert.deepEqual(await operations(), [first.id]);
  assert.equal((await progress(second)).happened, 'Waiting for a license');

  const responsibilities = async work => (await ok(`/work/${work.id}/obligations`)).items;
  const completeFollowUp = async work => {
    const task = (await responsibilities(work)).find(row => row.kind === 'task.manual');
    return api(`/work/${work.id}/tasks/${task.id}/complete`, { revision: task.revision });
  };
  const waive = async work => {
    const { id, revision } = await duty(work);
    await ok(`/work/${work.id}/obligations/${id}/waive`, { revision, reason: 'Editor provided separately' });
  };
  assert.equal((await completeFollowUp(second)).value.code, 'task_not_ready');
  await waive(second);
  assert.equal((await progress(second)).state, 'waived');
  assert.equal((await completeFollowUp(second)).status, 200, 'waiving software lets its dependent team task proceed without a seat');
  assert.deepEqual(await reservations(), [first.id], 'waiving a waiting request does not release another request’s seat');

  const spareCatalog = await ok('/catalog', {
    name: 'Second editor license', kind: 'software', target: 'waitlist-editor-spare', ownerId: 'owner', capacity: 1, requiresManager: true,
  });
  const submitSpare = async title => {
    const work = await ok('/work', { title, body: title, deduplicationKey: title }, requester);
    await ok(`/work/${work.id}/fulfilment`, {
      catalogId: spareCatalog.id, beneficiaryId: requester, purpose: title, expiresAt: future(3600000),
    }, requester);
    await ok('/grants', {
      id: `waitlist-spare-${work.id}`, principalId: 'owner', action: 'license.add', actionVersion: 1, target: 'waitlist-editor-spare',
      beneficiaryId: 'provider-employee-distinct', localBeneficiaryId: requester, connectionId: 'graph',
      verifierConnectionId: 'probe', validFrom: future(-60000), validUntil: future(86400000), maxUses: 10,
      conditions: { workId: work.id },
    }, manager);
    return work;
  };
  const unused = await submitSpare('Approved by a standing grant');
  assert.equal((await duty(unused)).state, 'pending', 'a manager’s standing grant reserves a free seat immediately');
  const next = await submitSpare('Waiting for the unused seat');
  assert.equal((await progress(next)).happened, 'Waiting for a license');
  await waive(unused);
  await process();
  const activeSpare = (await db.prepare(`SELECT work_id FROM work_catalog_reservations
    WHERE workspace_id='w' AND catalog_id=? AND released_at IS NULL`).bind(spareCatalog.id).all()).results;
  assert.deepEqual(activeSpare, [{ work_id: next.id }], 'waiving an unused reserved seat advances the next request');
  console.log('PASS CATALOG-005 software seat waitlist: portal status, safe FIFO release, execution gate and retries');
}
