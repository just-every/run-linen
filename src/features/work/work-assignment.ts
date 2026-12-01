import { ApiError, id, now } from '../../platform/http';
import type { WorkContext, WorkRecord } from './core';
import { assigneeGroupSql, assigneeRoleSql, departmentWorkBatch, workAssignmentSql, workDepartmentStaffSql } from './department-spaces';
import { notifyWorkEvent } from './notification-port';
import { ticketHistory } from './work-history';

export async function assignmentOptions(ctx: WorkContext, work: WorkRecord) {
  const { results } = await ctx.env.DB.prepare(`
    SELECT a.user_id id, u.name
    FROM work_records w
    JOIN memberships m ON m.workspace_id=w.workspace_id AND m.user_id=? AND m.active=1
    JOIN memberships a ON a.workspace_id=w.workspace_id
    JOIN users u ON u.id=a.user_id
    WHERE w.workspace_id=? AND w.id=? AND w.revision=?
      AND ${workAssignmentSql()} AND ${assigneeRoleSql}
      AND ${workDepartmentStaffSql('w','a')} AND ${assigneeGroupSql}
    ORDER BY u.name,a.user_id`)
    .bind(ctx.principal.userId, ctx.principal.workspaceId, work.id, work.revision)
    .all<{ id: string; name: string }>();
  return { assignees: results };
}

/** Assignment, its audit entry and the public update share the same current-authority guard. */
export async function assignWork(ctx: WorkContext, work: WorkRecord, revision: number, reason: string, assigneeId: string) {
  if (work.revision !== revision) throw new ApiError(409, 'revision_conflict', 'Work changed; refresh before deciding');
  const db = ctx.env.DB;
  const candidate = await db.prepare(`
    SELECT ${workDepartmentStaffSql('w','a')} department, ${assigneeGroupSql} inGroup
    FROM work_records w JOIN memberships a ON a.workspace_id=w.workspace_id AND a.user_id=?
    WHERE w.workspace_id=? AND w.id=? AND ${assigneeRoleSql}`)
    .bind(assigneeId, ctx.principal.workspaceId, work.id).first<{ department: number; inGroup: number }>();
  if (!candidate) throw new ApiError(422, 'assignee_unavailable', 'Assignee must be an active service operator');
  if (!candidate.department) throw new ApiError(422, 'department_assignee', 'Assignee must be current staff of this department');
  if (!candidate.inGroup) throw new ApiError(422, 'owner_not_in_group', "The ticket's owner must be an agent in its group");

  const at = now();
  const messageId = id();
  await departmentWorkBatch(ctx, work, [
    db.prepare('UPDATE work_records SET assignee_id=?,updated_at=?,revision=revision+1 WHERE workspace_id=? AND id=?')
      .bind(assigneeId, at, work.workspace_id, work.id),
    ticketHistory(ctx, work, 'work.assigned', { assignee: work.assignee_id }, { assignee: assigneeId }, at),
    db.prepare("INSERT INTO work_messages VALUES(?,?,?,?,'public',?,?,?)")
      .bind(messageId, work.workspace_id, work.id, ctx.principal.userId, `Assigned: ${reason}`, `transition:assign:${messageId}`, at),
  ], { assigneeId });
  try {
    await notifyWorkEvent(ctx, { workId: work.id, event: 'ticket.assigned', sourceId: `transition:${work.id}:${revision + 1}` });
  } catch (error) {
    // Notification readership can be withdrawn after the assignment has committed.
    if (!(error instanceof ApiError) || ![403, 404].includes(error.status)) throw error;
  }
  return { ...work, assignee_id: assigneeId, updated_at: at, revision: revision + 1 };
}
