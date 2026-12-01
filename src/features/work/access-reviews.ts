import { ApiError, id, now } from '../../platform/http';
import type { WorkContext } from './core';
import { currentWorkPrincipal } from './identity';
import { laterAccessEvidence } from './access-review-evidence';

interface ReviewRow {
  id: string;
  application_id: string;
  application_name: string;
  application_revision: number;
  reviewer_id: string;
  reviewer_name: string;
  scheduled_on: string;
  opened_at: string;
}

const projection = `SELECT r.*,coalesce(u.name,r.reviewer_id) AS reviewer_name FROM work_access_reviews r
  LEFT JOIN users u ON u.id=r.reviewer_id`;

function reviewRecord(row: ReviewRow, userId: string) {
  return {
    id: row.id, applicationId: row.application_id, applicationName: row.application_name,
    applicationRevision: row.application_revision, reviewerId: row.reviewer_id, reviewerName: row.reviewer_name,
    scheduledOn: row.scheduled_on, openedAt: row.opened_at, assignedToYou: row.reviewer_id === userId,
  };
}

export async function accessReviews(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  const { workspaceId, userId, roles } = ctx.principal;
  const rows = await ctx.env.DB.prepare(`${projection}
    WHERE r.workspace_id=? AND (r.reviewer_id=? OR ?)
    ORDER BY r.scheduled_on DESC,r.id DESC`)
    .bind(workspaceId,userId,roles.includes('owner') ? 1 : 0).all<ReviewRow>();
  return rows.results.map(row=>reviewRecord(row,userId));
}

async function reviewRow(ctx: WorkContext, reviewId: string) {
  await currentWorkPrincipal(ctx);
  const {workspaceId,userId,roles} = ctx.principal;
  const row = await ctx.env.DB.prepare(`${projection} WHERE r.workspace_id=? AND r.id=? AND (r.reviewer_id=? OR ?)`)
    .bind(workspaceId,reviewId,userId,roles.includes('owner') ? 1 : 0).first<ReviewRow>();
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
  const items = (await db.prepare(`WITH evidence AS (
      SELECT i.id,v.id AS verification_id,v.operation_id AS verified_operation_id,v.observed_at,
        row_number() OVER(PARTITION BY i.id ORDER BY v.observed_at DESC,o.created_at DESC,o.id DESC) AS rank
      FROM work_access_review_items i
      JOIN execution_operations s ON s.workspace_id=i.workspace_id AND s.id=i.source_operation_id
      JOIN execution_verifications sv ON sv.workspace_id=s.workspace_id AND sv.operation_id=s.id AND sv.state='verified'
      JOIN execution_operations o ON o.workspace_id=s.workspace_id AND o.resource=s.resource
      JOIN execution_verifications v ON v.workspace_id=o.workspace_id AND v.operation_id=o.id
      WHERE i.workspace_id=? AND i.review_id=? AND i.decision='remove' AND v.observed_at>=?
        AND ${laterAccessEvidence('o','v','s','sv')}
        AND json_extract(o.step_json,'$.action')=replace(json_extract(s.step_json,'$.action'),'.add','.remove')
    )
    SELECT i.*,coalesce(u.name,i.beneficiary_id) AS beneficiary_name,
      o.id AS operation_id,o.state AS operation_state,e.verification_id,e.verified_operation_id,e.observed_at
    FROM work_access_review_items i LEFT JOIN users u ON u.id=i.beneficiary_id
    LEFT JOIN execution_plans p ON p.workspace_id=i.workspace_id AND p.context_type='access-review'
      AND p.idempotency_key='access-review:'||i.id AND p.work_id=i.id
    LEFT JOIN execution_operations o ON o.workspace_id=p.workspace_id AND o.plan_id=p.id AND o.parent_id='initial'
    LEFT JOIN evidence e ON e.id=i.id AND e.rank=1
    WHERE i.workspace_id=? AND i.review_id=? ORDER BY i.entitlement_name,beneficiary_name,i.id`)
    .bind(workspace,reviewId,row.opened_at,workspace,reviewId).all<ItemRow>()).results.map(item=>({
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
  if (value !== 'certify' && value !== 'remove')
    throw new ApiError(422,'access_review_decision','Choose Certify access or Flag for removal');
  const db = ctx.env.DB, at = now();
  const result = await db.batch([
    db.prepare(`UPDATE work_access_review_items SET decision=?,decided_at=?
      WHERE workspace_id=? AND review_id=? AND id=? AND decision IS NULL
      AND EXISTS(SELECT 1 FROM work_access_reviews r JOIN memberships m
        ON m.workspace_id=r.workspace_id AND m.user_id=r.reviewer_id AND m.active=1
        WHERE r.workspace_id=? AND r.id=? AND r.reviewer_id=?)`)
      .bind(value,at,workspaceId,reviewId,itemId,workspaceId,reviewId,userId),
    db.prepare('INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()=1')
      .bind(id(),workspaceId,userId,'work.access_review_decided',itemId,JSON.stringify({reviewId,decision:value}),at),
  ]);
  if (!result[0].meta.changes)
    throw new ApiError(409,'access_review_decision_conflict','Decision is already recorded or the assignment changed');
  return {id:itemId,decision:value,decidedAt:at};
}
