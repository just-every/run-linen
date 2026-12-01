import type { WorkContext, WorkRecord } from './core';
import { id } from '../../platform/http';
import { workReadSql } from './department-spaces';
import { activeWorkflowLeadSql } from './ticket-workflow';
export type WorkNotificationEvent = 'ticket.received'|'ticket.public_update'|'ticket.requester_reply'|'ticket.resolved'|'ticket.closed'|'ticket.waiting_on_you'|'ticket.assigned'|'approval.requested'|'security.task'|'leaver.task';
export type WorkNotification = {workId:string;sourceId:string} & (
  | {event:'ticket.assigned';assigneeId?:string|null;groupId?:string|null}
  | {event:'ticket.requester_reply';assigneeId:string|null}
  | {event:Exclude<WorkNotificationEvent,'ticket.assigned'|'ticket.requester_reply'>}
);
let emit:((ctx:WorkContext,event:WorkNotification)=>Promise<unknown>)|undefined;
/** Bound by the execution module before the application accepts requests. */
export function setWorkNotificationPort(handler:NonNullable<typeof emit>){emit=handler}
export async function notifyWorkEvent(ctx:WorkContext,event:WorkNotification){if(emit)await emit(ctx,event)}

export async function notifyWorkAssignment(
  ctx: WorkContext,
  before: Pick<WorkRecord, 'id' | 'revision' | 'assignee_id' | 'group_id'>,
  after: { assigneeId: string | null; groupId?: string | null },
) {
  const assigneeId = after.assigneeId !== before.assignee_id ? after.assigneeId : null;
  const groupId = after.groupId !== before.group_id ? after.groupId : null;
  if (assigneeId || groupId) await notifyWorkEvent(ctx, {
    workId: before.id,
    event: 'ticket.assigned',
    sourceId: `assignment:${before.id}:${before.revision + 1}`,
    assigneeId,
    groupId,
  });
}

/** Append directly after placement so neither can commit independently. */
export function workflowNoticeStatement(ctx: WorkContext, workId: string, version: number, recipientId: string, at: string) {
  return ctx.env.DB.prepare(`INSERT INTO work_ticket_workflow_notices(id,workspace_id,work_id,version,recipient_id,created_at)
    SELECT ?,?,?,?,?,? WHERE changes()=1`)
    .bind(id(), ctx.principal.workspaceId, workId, version, recipientId, at);
}

/** Workflow notices are generic and remain visible only to current, authorized group leads. */
export async function workflowPortalNotices(ctx: WorkContext) {
  const rows = await ctx.env.DB.prepare(`SELECT n.id,n.work_id,n.created_at
    FROM work_ticket_workflow_notices n
    JOIN work_ticket_workflow_versions v ON v.workspace_id=n.workspace_id AND v.version=n.version
    JOIN work_records w ON w.workspace_id=n.workspace_id AND w.id=n.work_id
    JOIN memberships reader ON reader.workspace_id=n.workspace_id AND reader.user_id=n.recipient_id AND reader.active=1
    WHERE n.workspace_id=? AND n.recipient_id=? AND w.department_id IS NULL AND w.sensitivity='normal'
      AND json_array_length(w.protected_departments_json)=0 AND ${workReadSql('w', 'reader', false)}
      AND EXISTS(${activeWorkflowLeadSql('n.workspace_id', 'v.group_id', 'n.recipient_id')})
    ORDER BY n.created_at DESC,n.id DESC LIMIT 100`)
    .bind(ctx.principal.workspaceId, ctx.principal.userId).all<{ id: string; work_id: string; created_at: string }>();
  return rows.results.map(row => ({
    id: row.id, workId: row.work_id, createdAt: row.created_at, event: 'ticket.workflow_routed',
    url: `/app#/work/${encodeURIComponent(row.work_id)}`, state: 'available',
    subject: 'Ticket routed to your support group', body: 'Open the ticket in Linen to review it.',
  }));
}
