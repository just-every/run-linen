import { ApiError, id, now, requiredString } from '../../platform/http';
import { permit, type WorkContext } from './core';
import { currentWorkPrincipal } from './identity';
import { laterAccessEvidence, reviewTicketScope } from './access-review-evidence';

const activeDepartment = `(json_extract(a.data_json,'$.departmentId') IS NULL OR EXISTS (
  SELECT 1 FROM work_departments d WHERE d.workspace_id=a.workspace_id
    AND d.id=json_extract(a.data_json,'$.departmentId') AND d.active=1))`;

interface Schedule {
  application_id: string;
  first_on: string;
  next_on: string;
}

export async function accessReviewSchedules(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner']);
  return (await ctx.env.DB.prepare(`SELECT application_id AS applicationId, first_on AS firstOn, next_on AS nextOn
    FROM work_access_review_schedules WHERE workspace_id=? AND active=1 ORDER BY next_on,application_id`)
    .bind(ctx.principal.workspaceId).all()).results;
}

export async function scheduleAccessReview(ctx: WorkContext, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner']);
  const applicationId = requiredString(input.applicationId, 'applicationId');
  const firstOn = requiredString(input.firstOn, 'firstOn');
  const date = new Date(firstOn);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstOn) || !Number.isFinite(date.valueOf()) ||
      date.toISOString().slice(0,10) !== firstOn || firstOn < now().slice(0,10))
    throw new ApiError(422, 'review_date', 'Choose today or a future date (UTC)');
  const db = ctx.env.DB, workspace = ctx.principal.workspaceId;
  const result = await db.batch([
    db.prepare(`INSERT INTO work_access_review_schedules(workspace_id,application_id,first_on,next_on)
      SELECT a.workspace_id,a.id,?,? FROM svc_records a
      JOIN memberships reviewer ON reviewer.workspace_id=a.workspace_id AND reviewer.user_id=a.owner_id AND reviewer.active=1
      JOIN memberships actor ON actor.workspace_id=a.workspace_id AND actor.user_id=? AND actor.active=1
      WHERE a.workspace_id=? AND a.id=? AND a.kind='application' AND ${activeDepartment}
      AND EXISTS(SELECT 1 FROM json_each(actor.roles_json) WHERE value='owner')
      ON CONFLICT(workspace_id,application_id) DO UPDATE SET active=1,first_on=excluded.first_on,next_on=excluded.next_on
      WHERE work_access_review_schedules.active=0 AND NOT EXISTS(SELECT 1 FROM work_access_reviews r
        WHERE r.workspace_id=excluded.workspace_id AND r.application_id=excluded.application_id AND r.scheduled_on=excluded.next_on)`)
      .bind(firstOn, firstOn, ctx.principal.userId, workspace, applicationId),
    db.prepare('INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()=1')
      .bind(id(), workspace, ctx.principal.userId, 'work.access_review_scheduled', applicationId, JSON.stringify({firstOn}), now()),
  ]);
  if (!result[0].meta.changes)
    throw new ApiError(409, 'review_schedule_unavailable', 'Choose an unscheduled application with an active owner');
  return {applicationId, firstOn, nextOn: firstOn};
}

function nextQuarter(firstOn: string, nextOn: string, today: string) {
  const anchor = Number(firstOn.slice(8)), next = new Date(nextOn);
  // If the Worker was offline, open one review of current records and skip missed dates.
  do {
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + 3);
    const last = new Date(next);
    last.setUTCMonth(last.getUTCMonth()+1, 0);
    next.setUTCDate(Math.min(anchor, last.getUTCDate()));
  } while (next.toISOString().slice(0,10) <= today);
  return next.toISOString().slice(0,10);
}

export async function processDueAccessReviews(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner']);
  const db = ctx.env.DB, workspace = ctx.principal.workspaceId;
  const openedAt = now(), today = openedAt.slice(0,10);
  const schedules = (await db.prepare(`SELECT s.* FROM work_access_review_schedules s
    JOIN svc_records a ON a.workspace_id=s.workspace_id AND a.id=s.application_id AND a.kind='application'
    JOIN memberships m ON m.workspace_id=a.workspace_id AND m.user_id=a.owner_id AND m.active=1
    WHERE s.workspace_id=? AND s.active=1 AND s.next_on<=? AND ${activeDepartment}
    ORDER BY s.next_on,s.application_id LIMIT 20`).bind(workspace,today).all<Schedule>()).results;
  let opened = 0;
  for (const schedule of schedules) {
    const reviewId = id();
    const result = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO work_access_reviews
        (workspace_id,id,application_id,application_name,application_revision,reviewer_id,scheduled_on,opened_at)
        SELECT s.workspace_id,?,a.id,json_extract(a.data_json,'$.name'),a.revision,a.owner_id,s.next_on,?
        FROM work_access_review_schedules s
        JOIN svc_records a ON a.workspace_id=s.workspace_id AND a.id=s.application_id AND a.kind='application'
        JOIN memberships m ON m.workspace_id=a.workspace_id AND m.user_id=a.owner_id AND m.active=1
        JOIN memberships actor ON actor.workspace_id=s.workspace_id AND actor.user_id=? AND actor.active=1
        WHERE s.workspace_id=? AND s.application_id=? AND s.next_on=? AND s.active=1 AND ${activeDepartment}
          AND EXISTS(SELECT 1 FROM json_each(actor.roles_json) WHERE value='owner')`)
        .bind(reviewId,openedAt,ctx.principal.userId,workspace,schedule.application_id,schedule.next_on),
      db.prepare(`WITH candidates AS (
        SELECT r.workspace_id,r.id AS review_id,o.id AS source_operation_id,
          json_extract(f.application_json,'$.entitlementId') AS entitlement_id,
          json_extract(f.application_json,'$.entitlementName') AS entitlement_name,
          f.beneficiary_id,
          row_number() OVER (PARTITION BY json_extract(o.step_json,'$.connectionId'),
            json_extract(o.step_json,'$.target'),json_extract(o.step_json,'$.beneficiaryId'),f.beneficiary_id,
            json_extract(o.step_json,'$.action')
            ORDER BY v.observed_at DESC,o.created_at DESC,o.id DESC,f.id) AS rank
        FROM work_access_reviews r
        JOIN memberships reviewer ON reviewer.workspace_id=r.workspace_id AND reviewer.user_id=r.reviewer_id AND reviewer.active=1
        JOIN work_fulfilments f ON f.workspace_id=r.workspace_id
          AND json_extract(f.application_json,'$.applicationId')=r.application_id
        JOIN execution_plans p ON p.workspace_id=f.workspace_id AND p.context_type='work' AND p.work_id=f.work_id
        JOIN work_records w ON w.workspace_id=p.workspace_id AND w.id=p.work_id
        JOIN execution_operations o ON o.workspace_id=p.workspace_id AND o.plan_id=p.id AND o.parent_id='initial'
        JOIN execution_verifications v ON v.workspace_id=o.workspace_id AND v.operation_id=o.id AND v.state='verified'
        WHERE r.workspace_id=? AND r.id=? AND o.state='verified'
          AND ${reviewTicketScope('w','reviewer')}
          AND json_extract(o.step_json,'$.action') IN ('group.add','license.add')
          AND json_extract(o.step_json,'$.target')=json_extract(f.application_json,'$.target')
          AND json_extract(o.step_json,'$.localBeneficiaryId')=f.beneficiary_id
          AND NOT EXISTS(SELECT 1 FROM execution_operations later JOIN execution_verifications lv
            ON lv.workspace_id=later.workspace_id AND lv.operation_id=later.id
            WHERE ${laterAccessEvidence('later','lv','o')})
      )
      INSERT INTO work_access_review_items(workspace_id,id,review_id,source_operation_id,entitlement_id,entitlement_name,beneficiary_id)
      SELECT workspace_id,lower(hex(randomblob(16))),review_id,source_operation_id,entitlement_id,entitlement_name,beneficiary_id
      FROM candidates WHERE rank=1`).bind(workspace,reviewId),
      db.prepare(`UPDATE work_access_review_schedules SET next_on=? WHERE workspace_id=? AND application_id=? AND next_on=?
        AND EXISTS(SELECT 1 FROM work_access_reviews WHERE workspace_id=? AND id=?)`)
        .bind(nextQuarter(schedule.first_on,schedule.next_on,today),workspace,schedule.application_id,schedule.next_on,workspace,reviewId),
      db.prepare('INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()=1')
        .bind(id(),workspace,ctx.principal.userId,'work.access_review_opened',reviewId,'{}',openedAt),
    ]);
    opened += Number(result[0].meta.changes);
  }
  return {opened};
}
