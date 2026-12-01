import { ApiError, id, now } from '../../platform/http';
import type { WorkContext } from './core';
import { currentWorkPrincipal } from './identity';
import { reviewTicketScope } from './access-review-evidence';

interface ReviewRow {
  id: string;
  application_id: string;
  application_name: string;
  application_revision: number;
  reviewer_id: string;
  reviewer_name: string;
  scheduled_on: string;
  opened_at: string;
  inert: number;
}

const projection = `SELECT r.*,coalesce(u.name,r.reviewer_id) AS reviewer_name FROM work_access_reviews r
  LEFT JOIN users u ON u.id=r.reviewer_id
  JOIN memberships viewer ON viewer.workspace_id=r.workspace_id AND viewer.user_id=? AND viewer.active=1`;

const reviewAudience = `(EXISTS(SELECT 1 FROM json_each(viewer.roles_json) WHERE value='owner')
  OR (r.reviewer_id=viewer.user_id AND NOT EXISTS (
    SELECT 1 FROM work_access_review_items i
    LEFT JOIN execution_operations source ON source.workspace_id=i.workspace_id AND source.id=i.source_operation_id
    LEFT JOIN execution_plans plan ON plan.workspace_id=source.workspace_id AND plan.id=source.plan_id AND plan.context_type='work'
    LEFT JOIN work_records w ON w.workspace_id=plan.workspace_id AND w.id=plan.work_id
    WHERE i.workspace_id=r.workspace_id AND i.review_id=r.id AND (w.id IS NULL OR NOT ${reviewTicketScope('w','viewer')})
  )))`;

function reviewRecord(row: ReviewRow, userId: string) {
  return {
    id: row.id, applicationId: row.application_id, applicationName: row.application_name,
    applicationRevision: row.application_revision, reviewerId: row.reviewer_id, reviewerName: row.reviewer_name,
    scheduledOn: row.scheduled_on, openedAt: row.opened_at, historical: row.inert === 1,
    assignedToYou: row.reviewer_id === userId,
  };
}

export async function accessReviews(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  const { workspaceId, userId } = ctx.principal;
  const rows = await ctx.env.DB.prepare(`${projection}
    WHERE r.workspace_id=? AND ${reviewAudience}
    ORDER BY r.scheduled_on DESC,r.id DESC`)
    .bind(userId,workspaceId).all<ReviewRow>();
  return rows.results.map(row=>reviewRecord(row,userId));
}

async function reviewRow(ctx: WorkContext, reviewId: string) {
  await currentWorkPrincipal(ctx);
  const {workspaceId,userId} = ctx.principal;
  const row = await ctx.env.DB.prepare(`${projection} WHERE r.workspace_id=? AND r.id=? AND ${reviewAudience}`)
    .bind(userId,workspaceId,reviewId).first<ReviewRow>();
  if (!row) throw new ApiError(404,'access_review_not_found','Access review unavailable');
  return row;
}

interface ItemRow {
  id: string;
  entitlement_id: string;
  entitlement_name: string;
  beneficiary_id: string;
  beneficiary_name: string;
  source_operation_id: string;
  decision: 'certify' | 'remove' | null;
  decided_at: string | null;
  operation_id: string | null;
  operation_state: string | null;
  verification_id: string | null;
  verified_operation_id: string | null;
  observed_at: string | null;
}

export async function accessReview(ctx: WorkContext, reviewId: string) {
  const row = await reviewRow(ctx,reviewId);
  const db = ctx.env.DB, workspace = ctx.principal.workspaceId;
  const items = (await db.prepare(`SELECT i.*,coalesce(u.name,i.beneficiary_id) AS beneficiary_name,
      o.id AS operation_id,o.state AS operation_state,v.id AS verification_id,v.operation_id AS verified_operation_id,v.observed_at
    FROM work_access_review_items i LEFT JOIN users u ON u.id=i.beneficiary_id
    LEFT JOIN execution_plans p ON p.workspace_id=i.workspace_id AND p.context_type='access-review'
      AND p.idempotency_key='access-review:'||i.id AND p.work_id=i.id
    LEFT JOIN execution_operations o ON o.workspace_id=p.workspace_id AND o.plan_id=p.id AND o.parent_id='initial'
    LEFT JOIN execution_verifications v ON v.workspace_id=o.workspace_id AND v.id=(
      SELECT proof.id FROM execution_verifications proof
      WHERE proof.workspace_id=o.workspace_id AND proof.operation_id=o.id AND proof.state='verified'
        AND i.decision='remove' AND o.state='verified' AND proof.observed_at>=i.decided_at
      ORDER BY proof.observed_at,proof.id LIMIT 1)
    WHERE i.workspace_id=? AND i.review_id=? ORDER BY i.entitlement_name,beneficiary_name,i.id`)
    .bind(workspace,reviewId).all<ItemRow>()).results.map(item=>({
      id: item.id, entitlementId: item.entitlement_id, entitlementName: item.entitlement_name,
      beneficiaryId: item.beneficiary_id, beneficiaryName: item.beneficiary_name, sourceOperationId: item.source_operation_id,
      decision: item.decision, decidedAt: item.decided_at, decidedBy: item.decision ? row.reviewer_id : null,
      status: !item.decision ? 'awaiting_decision' : item.decision === 'certify' ? 'certified'
        : item.verification_id ? 'removal_verified' : 'removal_pending',
      execution: item.verification_id ? {
        operationId: item.verified_operation_id, verificationId: item.verification_id, observedAt: item.observed_at,
      } : item.operation_id ? {operationId: item.operation_id, state: item.operation_state} : null,
    }));
  const state = items.some(item=>item.status==='awaiting_decision') ? 'awaiting_decisions'
    : items.some(item=>item.status==='removal_pending') ? 'removals_pending' : 'complete';
  return {...reviewRecord(row,ctx.principal.userId),state,items};
}

export async function decideAccessReview(ctx: WorkContext, reviewId: string, itemId: string, value: unknown) {
  const row = await reviewRow(ctx,reviewId);
  const { workspaceId, userId } = ctx.principal;
  if (row.reviewer_id !== userId)
    throw new ApiError(403,'access_review_reviewer_required','Only the assigned reviewer can decide');
  if (row.inert)
    throw new ApiError(409,'access_review_historical','Restored review decisions are read-only');
  if (value !== 'certify' && value !== 'remove')
    throw new ApiError(422,'access_review_decision','Choose Certify access or Flag for removal');
  const db = ctx.env.DB, at = now();
  const result = await db.batch([
    db.prepare(`WITH assigned_review AS MATERIALIZED (
      SELECT r.id FROM work_access_reviews r JOIN memberships viewer
        ON viewer.workspace_id=r.workspace_id AND viewer.user_id=r.reviewer_id AND viewer.active=1
      WHERE r.workspace_id=? AND r.id=? AND r.reviewer_id=? AND r.inert=0 AND ${reviewAudience}
    )
      UPDATE work_access_review_items SET decision=?,decided_at=?
      WHERE workspace_id=? AND review_id IN (SELECT id FROM assigned_review) AND id=? AND decision IS NULL`)
      .bind(workspaceId,reviewId,userId,value,at,workspaceId,itemId),
    db.prepare('INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()=1')
      .bind(id(),workspaceId,userId,'work.access_review_decided',itemId,JSON.stringify({reviewId,decision:value}),at),
  ]);
  if (!result[0].meta.changes)
    throw new ApiError(409,'access_review_decision_conflict','Decision is already recorded or the assignment changed');
  return {id:itemId,decision:value,decidedAt:at};
}
