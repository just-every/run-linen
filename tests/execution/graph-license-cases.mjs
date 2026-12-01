import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const E3 = '6fd2c87f-b296-42f0-b197-1e91e994b900';
const E5 = 'c7df2760-2c81-4ef7-b578-5b5392b571df';

/** ACCESS-001 point 3: native grant, plan, dispatch, process and operations doors; only the Graph license network edge is faked. */
export async function licenseChecks({ call, db }) {
  const operate = async (beneficiaryId) => {
    const payload = { skuId: E3 };
    const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const grant = await call('/grants', {
      principalId: 'actor', beneficiaryId, action: 'license.add', actionVersion: 1, target: E3,
      connectionId: 'graph', maxUses: 1, conditions: { payloadHash },
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: new Date(Date.now() + 3600000).toISOString(),
    }, 'issuer');
    assert.equal(grant.status, 201, JSON.stringify(grant));
    const plan = await call('/plans', {
      workId: 'work', revision: 1, idempotencyKey: crypto.randomUUID(),
      steps: [{ action: 'license.add', actionVersion: 1, target: E3, beneficiaryId, connectionId: 'graph', grantId: grant.body.id, grantVersion: grant.body.version, payload }],
    });
    assert.equal(plan.status, 201, JSON.stringify(plan));
    const dispatched = await call(`/plans/${plan.body.id}/dispatch`, { expectedRevision: 1 });
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched));
    await call('/execution/process', {});
    const op = (await call('/operations')).body.find((o) => o.id === dispatched.body[0].id);
    const verification = await db
      .prepare('SELECT state,evidence_json FROM execution_verifications WHERE operation_id=? ORDER BY rowid DESC LIMIT 1')
      .bind(op.id).first();
    return { op, verification };
  };
  const events = async () => (await call('/fixture', { graphLicense: {} })).body.log;

  // The named beneficiary holds no E3 license, the write is accepted, and a separate licenseDetails read shows it.
  await call('/fixture', { graphLicense: { reset: true, readback: 'faithful' } });
  const named = 'synthetic-linen-e3-user';
  const { op, verification } = await operate(named);
  assert.equal(op.state, 'effect_verified', JSON.stringify(op));
  const log = (await events()).filter((e) => e.user === named);
  assert.deepEqual(log.map((e) => e.op), ['read', 'assign', 'read'], 'absent read, then assignLicense, then a separate licenseDetails read');
  assert.deepEqual(log[0].skus, [], 'the E3 SKU is absent before assignLicense');
  assert.deepEqual(log[1].skus, [E3]);
  assert.deepEqual(log[2].skus, [E3], 'the E3 SKU is present afterwards');
  assert.equal(verification.state, 'effect_verified');
  assert.equal(JSON.parse(verification.evidence_json).present, true);

  // An accepted write followed by a different SKU on readback is never verified.
  await call('/fixture', { graphLicense: { reset: true, readback: 'wrong-sku' } });
  const wrong = 'synthetic-linen-e3-wrong';
  const bad = await operate(wrong);
  assert.notEqual(bad.op.state, 'effect_verified', 'wrong-SKU readback stays unverified');
  assert.equal(bad.op.state, 'unknown');
  const badLog = (await events()).filter((e) => e.user === wrong);
  assert.deepEqual(badLog.map((e) => e.op), ['read', 'assign', 'read']);
  assert.deepEqual(badLog[2].skus, [E5]);
  const rows = await db
    .prepare("SELECT state FROM execution_verifications WHERE operation_id=?")
    .bind(bad.op.id).all();
  assert.ok(rows.results.length > 0 && rows.results.every((r) => r.state !== 'effect_verified'), 'no effect_verified row for the wrong SKU');
  await call('/fixture', { graphLicense: { reset: true, readback: 'faithful' } });
}

export async function accessReviewChecks(call, db) {
  async function ok(path, body, user = 'issuer', status = 200) {
    const result = await call(path, body, user);
    assert.equal(result.status, status, `ACCESS-009 ${path}: ${JSON.stringify(result.body)}`);
    return result.body;
  }

  const app = await ok('/applications', {
    name: 'GitHub', ownerId: 'other', approverIds: [], connector: 'GitHub access via Graph assignment group',
    sensitivity: 'internal', entitlements: ['write', 'read', 'unverified', 'prior', 'private'].map(kind=>({
      name:kind, target:`review-${kind}`, costCents:0, billingPeriod:'month',
    })),
  },'issuer',201);
  const grant = async (target, action) => ok('/grants', {
    action, actionVersion:1, target, localBeneficiaryId:'employee', beneficiaryId:'provider-employee',
    connectionId:'graph', verifierConnectionId:'probe', principalId:'actor', maxUses:5,
    validFrom:new Date(Date.now()-60000).toISOString(), validUntil:new Date(Date.now()+3600000).toISOString(),
  },'issuer',201);
  const operations = {}, workByEntitlement = {};
  for (const entitlement of app.data.entitlements) {
    const {id:catalogId} = await ok('/catalog', {
      name:`GitHub ${entitlement.name}`, kind:'access', applicationId:app.id, entitlementId:entitlement.id,
    },'issuer',201);
    const work = await ok('/work',{title:`GitHub ${entitlement.name}`,body:'GitHub access',deduplicationKey:entitlement.id},'employee',201);
    await ok(`/work/${work.id}/fulfilment`,{catalogId,beneficiaryId:'employee',purpose:'GitHub access'},'employee',201);
    const g = await grant(entitlement.target,'group.add');
    const plan = await ok('/plans',{workId:work.id,revision:work.revision,idempotencyKey:`review-fixture-${entitlement.id}`,
      steps:[{
        action:'group.add',actionVersion:1,target:entitlement.target,beneficiaryId:'provider-employee',
        localBeneficiaryId:'employee',connectionId:'graph',verifierConnectionId:'probe',grantId:g.id,grantVersion:g.version,
      }]},'actor',201);
    const [operation] = await ok(`/plans/${plan.id}/dispatch`,{expectedRevision:plan.revision},'actor');
    await ok('/execution/process',{});
    operations[entitlement.name] = operation;
    workByEntitlement[entitlement.name] = work;
    if (entitlement.name!=='unverified')
      await ok(`/operations/${operation.id}/verify`,{verifierVersion:1});
  }
  await db.prepare("UPDATE work_records SET sensitivity='hr' WHERE id=?").bind(workByEntitlement.private.id).run();

  const today = new Date().toISOString().slice(0,10);
  assert.equal((await call('/access-review-schedules',{applicationId:app.id,firstOn:today},'other')).status,403);
  assert.equal((await call('/access-review-schedules',{applicationId:app.id,firstOn:'2030-02-30'},'issuer')).status,422);
  await ok('/access-review-schedules',{applicationId:app.id,firstOn:today},'issuer',201);
  const runs = await Promise.all([ok('/access-review-schedules/process',{}),ok('/access-review-schedules/process',{})]);
  assert.equal(runs.reduce((sum,run)=>sum+run.opened,0),1,'concurrent sweeps open exactly one review');
  assert.ok((await ok('/access-review-schedules')).items[0].nextOn>today);
  const [scheduled] = (await ok('/access-reviews',undefined,'other')).items;
  assert.equal(scheduled.reviewerId,'other');
  assert.equal(scheduled.scheduledOn,today);
  const path = `/access-reviews/${scheduled.id}`;
  const review = await ok(path,undefined,'other');
  assert.deepEqual(review.items.map(i=>i.entitlementName),['prior','read','write'],
    'only verified app grants within the assigned reviewer’s source scope are reviewed');
  assert.deepEqual((await ok('/access-reviews',undefined,'employee')).items,[]);
  assert.equal((await call(path,undefined,'actor')).status,404);
  await db.batch([
    db.prepare("INSERT INTO workspaces VALUES('review-foreign','Other company',?)").bind(new Date().toISOString()),
    db.prepare("INSERT INTO memberships VALUES('review-foreign','other','[\"operator\"]',1)"),
  ]);
  assert.equal((await call(path+'/export',undefined,'other','review-foreign')).status,404,'workspace boundary covers exports');
  assert.equal((await call(path+'/items/'+review.items[0].id+'/decision',{decision:'certify'},'other','review-foreign')).status,404);
  await ok(path);
  assert.ok(await db.prepare("SELECT 1 FROM audit_events WHERE workspace_id='w' AND actor_id='issuer' AND action='work.access_review_read' AND target=?")
    .bind(scheduled.id).first(),'privileged workspace-owner reads are audited');

  const [prior,retain,remove] = review.items;
  const priorPath = `${path}/items/${prior.id}`;
  const retainPath = `${path}/items/${retain.id}`, removePath = `${path}/items/${remove.id}`;
  await db.prepare("UPDATE work_records SET sensitivity='hr' WHERE id=?").bind(workByEntitlement.read.id).run();
  assert.equal((await call(path+'/export',undefined,'other')).status,404,'a later HR restriction closes the reviewer’s export');
  assert.equal((await call(retainPath+'/decision',{decision:'certify'},'other')).status,404);
  await db.prepare("UPDATE work_records SET sensitivity='normal' WHERE id=?").bind(workByEntitlement.read.id).run();
  assert.equal((await call(retainPath+'/decision',{decision:'certify'},'issuer')).status,403,'workspace owner cannot decide for reviewer');
  assert.equal((await call(retainPath+'/decision',{decision:'certify'},'employee')).status,404);
  await ok(retainPath+'/decision',{decision:'certify'},'other');
  assert.equal((await call(retainPath+'/decision',{decision:'remove'},'other')).status,409,'recorded decision is immutable');
  await db.prepare("UPDATE memberships SET active=0 WHERE workspace_id='w' AND user_id='other'").run();
  assert.equal((await call(removePath+'/decision',{decision:'remove'},'other')).status,404,'inactive reviewer cannot decide');
  await db.prepare("UPDATE memberships SET active=1 WHERE workspace_id='w' AND user_id='other'").run();
  await ok(removePath+'/decision',{decision:'remove'},'other');
  const pending = await ok(path+'/export');
  assert.equal(pending.state,'awaiting_decisions','an undecided item remains visible alongside pending removal');
  assert.equal(pending.items.find(item=>item.id===remove.id).status,'removal_pending');
  assert.equal(pending.items.find(item=>item.id===remove.id).execution,null,'a review decision does not execute');
  assert.ok((await ok('/fixture',{reviewGroups:true})).reviewGroups.includes('review-write'));

  const removal = await grant('review-write','group.remove');
  const wrongGrant = await grant('review-read','group.remove');
  assert.equal((await call(removePath+'/removal',{grantId:removal.id,grantVersion:removal.version},'other')).status,403);
  assert.equal((await call(removePath+'/removal',{grantId:wrongGrant.id,grantVersion:wrongGrant.version},'issuer')).status,403,
    'execution refuses a grant for another entitlement');
  const {items:available} = await ok(removePath+'/grants');
  assert.deepEqual(available.map(g=>g.id),[removal.id]);
  const queued = await ok(removePath+'/removal',{grantId:removal.id,grantVersion:removal.version});
  assert.equal(queued.state,'queued');
  assert.equal((await ok(removePath+'/removal',{grantId:removal.id,grantVersion:removal.version})).operationId,queued.operationId);
  assert.equal((await call(removePath+'/verify',{},'issuer')).status,409,'queued effect is still pending');
  await ok('/execution/process',{});
  const observedGroups=(await ok('/fixture',{reviewGroups:true})).reviewGroups;
  assert.ok(!observedGroups.includes('review-write') && observedGroups.includes('review-read'),'only the exact flagged access is removed');
  const afterExecution = await ok(path);
  assert.equal(afterExecution.items.find(item=>item.id===remove.id).execution.state,'effect_verified');
  assert.equal(afterExecution.items.find(item=>item.id===remove.id).status,'removal_pending','effect-only readback does not settle the review');
  await ok('/fixture',{invalidProbe:true});
  assert.equal((await call(removePath+'/verify',{},'issuer')).status,409);
  assert.equal((await ok(path+'/export')).items.find(item=>item.id===remove.id).status,'removal_pending','failed independent readback stays pending');
  await ok('/fixture',{});
  await ok(removePath+'/verify',{});
  // A separate workflow may remove the same entitlement before the reviewer decides.
  const priorGrant = await grant('review-prior','group.remove');
  const originalPrior = workByEntitlement.prior;
  const priorPlan = await ok('/plans',{workId:originalPrior.id,revision:originalPrior.revision,idempotencyKey:'review-prior-removal',
    steps:[{...JSON.parse(operations.prior.step_json),action:'group.remove',grantId:priorGrant.id,grantVersion:priorGrant.version}]},'actor',201);
  const [priorRemoval] = await ok(`/plans/${priorPlan.id}/dispatch`,{expectedRevision:priorPlan.revision},'actor');
  await ok('/execution/process',{});
  await ok(`/operations/${priorRemoval.id}/verify`,{verifierVersion:1});
  await ok(priorPath+'/decision',{decision:'remove'},'other');
  const pendingPrior = (await ok(path+'/export')).items.find(item=>item.id===prior.id);
  assert.equal(pendingPrior.status,'removal_pending','an earlier removal cannot satisfy a later review decision');
  assert.equal(pendingPrior.execution,null,'an unrelated operation is not review evidence');
  const queuedPrior = await ok(priorPath+'/removal',{grantId:priorGrant.id,grantVersion:priorGrant.version});
  await ok('/execution/process',{});
  await ok(priorPath+'/verify',{});
  const evidence = await ok(path+'/export',undefined,'other');
  assert.equal(evidence.state,'complete');
  assert.equal(evidence.applicationName,'GitHub');
  assert.equal(evidence.reviewerId,'other');
  assert.ok(evidence.exportedAt && evidence.openedAt);
  assert.deepEqual(evidence.items.map(i=>[i.status,i.decidedBy]),[
    ['removal_verified','other'],['certified','other'],['removal_verified','other'],
  ]);
  assert.ok(evidence.items.every(i=>i.decidedAt));
  assert.equal(evidence.items[0].execution.operationId,queuedPrior.operationId);
  assert.equal(evidence.items[1].sourceOperationId,operations.read.id);
  assert.equal(evidence.items[2].execution.operationId,queued.operationId);
  assert.ok(evidence.items[2].execution.observedAt && evidence.items[2].execution.verificationId);

  // Simulate the native archive's inert projection at the application doors.
  await db.batch([
    db.prepare('UPDATE work_access_reviews SET inert=1 WHERE workspace_id=? AND id=?').bind('w',scheduled.id),
    db.prepare('UPDATE work_access_review_schedules SET active=0,next_on=? WHERE workspace_id=? AND application_id=?')
      .bind(today,'w',app.id),
  ]);
  assert.equal((await ok('/access-review-schedules/process',{})).opened,0);
  assert.equal((await ok(path+'/export')).historical,true);
  assert.equal((await call(retainPath+'/decision',{decision:'certify'},'other')).body.error.code,'access_review_historical');
  assert.equal((await call(removePath+'/removal',{grantId:removal.id,grantVersion:removal.version},'issuer'))
    .body.error.code,'access_review_historical');
  await ok('/access-review-schedules',{applicationId:app.id,firstOn:'2099-01-01'},'issuer',201);

  // The next snapshot omits the verified removal while retaining the certified entitlement.
  await db.prepare("UPDATE work_access_review_schedules SET first_on='2020-01-31',next_on='2020-01-31' WHERE application_id=?")
    .bind(app.id).run();
  assert.equal((await ok('/access-review-schedules/process',{})).opened,1);
  const later = (await ok('/access-reviews',undefined,'other')).items.find(r=>r.id!==scheduled.id);
  const nextReview = await ok(`/access-reviews/${later.id}`,undefined,'other');
  assert.deepEqual(nextReview.items.map(i=>i.entitlementName),['read']);
  const nextItemPath = `/access-reviews/${later.id}/items/${nextReview.items[0].id}`;
  await ok(nextItemPath+'/decision',{decision:'remove'},'other');
  // An independently verified snapshot cannot remove a re-grant made after that snapshot.
  const newGrant = await grant('review-read','group.add');
  const originalRead = workByEntitlement.read;
  const newPlan = await ok('/plans',{workId:originalRead.id,revision:originalRead.revision,
    idempotencyKey:'review-new-grant',steps:[{
      ...JSON.parse(operations.read.step_json),grantId:newGrant.id,grantVersion:newGrant.version,
    }]},'actor',201);
  await ok(`/plans/${newPlan.id}/dispatch`,{expectedRevision:newPlan.revision},'actor');
  await ok('/execution/process',{});
  const staleResult = await call(nextItemPath+'/removal',{grantId:wrongGrant.id,grantVersion:wrongGrant.version},'issuer');
  assert.equal(staleResult.status,409);
  assert.equal(staleResult.body.error.code,'access_review_source_changed');
  const {nextOn} = (await ok('/access-review-schedules')).items[0];
  assert.ok(nextOn>today);
  const nextDate = new Date(nextOn);
  assert.ok([0,3,6,9].includes(nextDate.getUTCMonth()) && nextDate.getUTCDate()>=30,'quarterly recurrence keeps the original month-end anchor');
  console.log('PASS ACCESS-009 scheduled review, scoped decisions and export, standing removal authority and independent verification');
}
