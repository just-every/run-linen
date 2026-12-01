import type { WorkContext, WorkRecord } from './core';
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
