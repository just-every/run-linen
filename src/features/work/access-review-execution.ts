import { ApiError, now, requiredString } from '../../platform/http';
import { connection } from '../execution/connectors';
import { dispatchPlan, proposePlan } from '../execution/plans';
import type { Plan, Step } from '../execution/types';
import { reviewRemovalSource } from './access-review-authority';
import { accessReview } from './access-reviews';
import { permit, type WorkContext } from './core';
import { currentWorkPrincipal } from './identity';

export async function removalGrants(ctx: WorkContext, reviewId: string, itemId: string) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner']);
  const {step,action} = await reviewRemovalSource(ctx,itemId,reviewId);
  const at = now();
  return (await ctx.env.DB.prepare(`SELECT g.id,g.version,coalesce(u.name,g.principal_id) AS actorName
    FROM execution_grants g
    JOIN memberships m ON m.workspace_id=g.workspace_id AND m.user_id=g.principal_id AND m.active=1
    LEFT JOIN users u ON u.id=g.principal_id
    WHERE g.workspace_id=? AND g.action=? AND g.target=? AND g.connection_id=?
      AND g.beneficiary_id=? AND g.local_beneficiary_id=? AND g.valid_from<=? AND g.valid_until>?
      AND json_extract(g.conditions_json,'$.verifierConnectionId') IS NOT NULL
      AND EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value IN ('owner','operator','integration'))
      AND NOT EXISTS(SELECT 1 FROM execution_grants latest WHERE latest.workspace_id=g.workspace_id
        AND latest.id=g.id AND latest.version>g.version)
      AND NOT EXISTS(SELECT 1 FROM execution_grant_revocations r WHERE r.workspace_id=g.workspace_id
        AND r.grant_id=g.id AND r.version=g.version)
    ORDER BY g.created_at DESC`)
    .bind(ctx.principal.workspaceId,action,step.target,step.connectionId,step.beneficiaryId,
      step.localBeneficiaryId!,at,at).all<{id:string;version:number;actorName:string}>()).results;
}

export async function queueReviewRemoval(ctx: WorkContext, reviewId: string, itemId: string, input: Record<string,unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner']);
  const review = await accessReview(ctx,reviewId);
  if (review.historical)
    throw new ApiError(409,'access_review_historical','Restored reviews are read-only');
  const item = review.items.find(item=>item.id===itemId);
  if (!item || item.decision!=='remove')
    throw new ApiError(409,'access_review_removal_unavailable','Choose a flagged review item');
  if (item.execution) return item.execution;
  const {step:source,action} = await reviewRemovalSource(ctx,itemId,reviewId);
  const grantId = requiredString(input.grantId,'grantId'), grantVersion = Number(input.grantVersion);
  if (!Number.isSafeInteger(grantVersion) || grantVersion < 1)
    throw new ApiError(422,'access_review_grant_version','Choose a valid removal grant version');
  const db = ctx.env.DB, workspace = ctx.principal.workspaceId;
  const grant = await db.prepare(`SELECT g.conditions_json,g.connection_revision,g.mapping_id,g.mapping_revision,g.principal_id,m.roles_json
    FROM execution_grants g JOIN memberships m ON m.workspace_id=g.workspace_id AND m.user_id=g.principal_id AND m.active=1
    WHERE g.workspace_id=? AND g.id=? AND g.version=?`)
    .bind(workspace,grantId,grantVersion).first<{conditions_json:string;connection_revision:number;
      mapping_id:string;mapping_revision:number;principal_id:string;roles_json:string}>();
  if (!grant) throw new ApiError(403,'access_review_grant_required','A current removal grant is required');
  const conditions = JSON.parse(grant.conditions_json);
  const step: Step = {
    action, actionVersion:1, target:source.target, beneficiaryId:source.beneficiaryId,
    localBeneficiaryId:source.localBeneficiaryId, connectionId:source.connectionId,
    connectionRevision:grant.connection_revision,mappingId:grant.mapping_id,mappingRevision:grant.mapping_revision,
    grantId,grantVersion,verifierConnectionId:conditions.verifierConnectionId,
    verifierConnectionRevision:conditions.verifierConnectionRevision,
  };
  if (!step.verifierConnectionId || step.verifierConnectionId === step.connectionId)
    throw new ApiError(409,'verifier_configuration_required','Choose a removal grant with an independent verifier');
  await connection(ctx,step.verifierConnectionId,'workflow-probe',true,step.verifierConnectionRevision);
  const actor = {...ctx, principal:{...ctx.principal,userId:grant.principal_id,roles:JSON.parse(grant.roles_json)}};
  const idempotencyKey = `access-review:${itemId}`;
  const prior = () => db.prepare('SELECT * FROM execution_plans WHERE workspace_id=? AND idempotency_key=?')
    .bind(workspace,idempotencyKey).first<Plan>();
  let plan = await prior();
  if (!plan) {
    try {
      plan = await proposePlan(actor,{contextType:'access-review',workId:itemId,revision:1,steps:[step],idempotencyKey});
    } catch (error) {
      plan = await prior();
      if (!plan) throw error;
    }
  }
  const savedStep = (JSON.parse(plan.steps_json) as Step[])[0];
  if (plan.actor_id !== grant.principal_id || savedStep.grantId !== grantId || savedStep.grantVersion !== grantVersion)
    throw new ApiError(409,'access_review_execution_conflict','A different grant is already being used for this removal');
  try {
    const [operation] = await dispatchPlan(actor,{planId:plan.id,expectedRevision:plan.revision});
    return {operationId:operation.id,state:operation.state};
  } catch (error) {
    const operation = await db.prepare("SELECT id,state FROM execution_operations WHERE workspace_id=? AND plan_id=? AND parent_id='initial'")
      .bind(workspace,plan.id).first<{id:string;state:string}>();
    if (operation) return {operationId:operation.id,state:operation.state};
    // Release proposals that admitted no operation so the owner can select a current grant.
    await db.prepare("DELETE FROM execution_plans WHERE workspace_id=? AND id=? AND state='proposed' AND revision=?")
      .bind(workspace,plan.id,plan.revision).run();
    throw error;
  }
}
