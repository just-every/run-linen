import { ApiError } from '../../platform/http';
import type { CoreContext, Step } from '../execution/types';
import { sourceGrant, removalFor, newerGrant } from './access-review-evidence';

export async function reviewRemovalSource(ctx: CoreContext, itemId: string, reviewId?: string) {
  const {workspaceId,userId} = ctx.principal, db = ctx.env.DB;
  const item = await db.prepare(`SELECT i.source_operation_id,i.beneficiary_id FROM work_access_review_items i
    JOIN work_access_reviews r ON r.workspace_id=i.workspace_id AND r.id=i.review_id AND r.inert=0
    JOIN memberships m ON m.workspace_id=i.workspace_id AND m.user_id=? AND m.active=1
    WHERE i.workspace_id=? AND i.id=? AND i.decision='remove' AND (? IS NULL OR i.review_id=?)
    AND EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value IN ('owner','operator','integration'))`)
    .bind(userId,workspaceId,itemId,reviewId??null,reviewId??null).first<{source_operation_id:string;beneficiary_id:string}>();
  if (!item) throw new ApiError(404,'access_review_removal_unavailable','Flagged removal unavailable');
  const source = await sourceGrant(db, workspaceId, item.source_operation_id);
  if (!source || await newerGrant(db,source))
    throw new ApiError(409,'access_review_source_changed','The recorded grant changed. Review the latest access before removal.');
  const step = JSON.parse(source.step_json) as Step, action = removalFor(step);
  if (!action || !step.localBeneficiaryId || step.localBeneficiaryId !== item.beneficiary_id)
    throw new ApiError(409,'access_review_source_changed','The verified access scope is unavailable');
  return {source,step,action};
}

export async function assertReviewRemoval(ctx: CoreContext, itemId: string, revision: number, steps: Step[]) {
  const {step:source,action} = await reviewRemovalSource(ctx,itemId);
  const [step] = steps;
  if (revision !== 1 || steps.length !== 1 || step.action !== action ||
      step.target !== source.target || step.connectionId !== source.connectionId ||
      step.beneficiaryId !== source.beneficiaryId || step.localBeneficiaryId !== source.localBeneficiaryId ||
      step.expiresAt || step.revocationGrantId || step.compensationGrantId || step.expectedPresent !== undefined || step.payload ||
      step.cohort || step.sourceId || !step.verifierConnectionId || step.verifierConnectionId === step.connectionId)
    throw new ApiError(403,'access_review_scope_changed','Removal must match the recorded entitlement and use an independent verifier');
}
