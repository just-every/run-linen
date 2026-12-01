import { ApiError, now } from '../../platform/http';
import { getWork, type WorkContext } from './core';
import { departmentNotHrSql } from './department-spaces';

export const surveyPrivacySql = `w.sensitivity='normal' AND ${departmentNotHrSql('w')}
  AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=w.workspace_id
    AND e.person_id IN (w.requester_id,w.beneficiary_id,w.pending_person_id))`;
const surveyOpenSql = `w.portal_intake=1 AND w.state='closed' AND w.merged_into IS NULL AND ${surveyPrivacySql}`;

/** The close transaction records one invitation and freezes attribution at that close. */
export function inviteSatisfactionSurvey(ctx: WorkContext, workId: string, closedRevision: number, at: string) {
  return ctx.env.DB.prepare(`INSERT INTO work_satisfaction_surveys(workspace_id,work_id,group_id,agent_id,invited_at)
    SELECT w.workspace_id,w.id,w.group_id,
      CASE WHEN NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=w.workspace_id AND e.person_id=w.assignee_id)
        THEN w.assignee_id END,? FROM work_records w
    WHERE w.workspace_id=? AND w.id=? AND w.revision=? AND ${surveyOpenSql}
      AND EXISTS(SELECT 1 FROM memberships m WHERE m.workspace_id=w.workspace_id AND m.user_id=w.requester_id AND m.active=1)
    ON CONFLICT(workspace_id,work_id) DO NOTHING`)
    .bind(at, ctx.principal.workspaceId, workId, closedRevision);
}

export async function satisfactionForRequester(ctx: WorkContext, workId: string) {
  const row = await ctx.env.DB.prepare(`SELECT s.responded_at FROM work_satisfaction_surveys s
    JOIN work_records w ON w.workspace_id=s.workspace_id AND w.id=s.work_id
    JOIN memberships m ON m.workspace_id=w.workspace_id AND m.user_id=w.requester_id AND m.active=1
    WHERE s.workspace_id=? AND s.work_id=? AND w.requester_id=? AND ${surveyOpenSql}`)
    .bind(ctx.principal.workspaceId, workId, ctx.principal.userId).first<{ responded_at: string | null }>();
  return row ? { responded: row.responded_at !== null } : undefined;
}

export async function answerSatisfactionSurvey(ctx: WorkContext, workId: string, body: Record<string, unknown>) {
  const work = await getWork(ctx, workId);
  const { workspaceId, userId } = ctx.principal;
  if (work.requester_id !== userId)
    throw new ApiError(403, 'survey_requester', 'Only the requester can answer this survey');

  const { rating, comment } = body;
  if (rating !== 'satisfied' && rating !== 'dissatisfied')
    throw new ApiError(422, 'survey_rating', 'Choose Satisfied or Dissatisfied');
  if (comment !== undefined && (typeof comment !== 'string' || comment.length > 2000))
    throw new ApiError(422, 'survey_comment', 'Comments can be up to 2,000 characters');

  // Check current eligibility and membership in the same write that claims the empty response.
  const result = await ctx.env.DB.prepare(`UPDATE work_satisfaction_surveys SET rating=?,comment=?,responded_at=?
    WHERE workspace_id=? AND work_id=? AND responded_at IS NULL AND EXISTS(
      SELECT 1 FROM work_records w JOIN memberships m
        ON m.workspace_id=w.workspace_id AND m.user_id=w.requester_id AND m.active=1
      WHERE w.workspace_id=work_satisfaction_surveys.workspace_id AND w.id=work_satisfaction_surveys.work_id
        AND w.requester_id=? AND ${surveyOpenSql})`)
    .bind(rating, typeof comment === 'string' ? comment.trim() || null : null, now(), workspaceId, workId, userId).run();
  if (result.meta.changes) return { responded: true };
  if ((await satisfactionForRequester(ctx, workId))?.responded)
    throw new ApiError(409, 'survey_answered', 'Feedback has already been recorded for this request');
  throw new ApiError(409, 'survey_unavailable', 'This request has no open satisfaction survey');
}
