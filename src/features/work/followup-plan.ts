import { id } from "../../platform/http";
import type { BusinessCalendar } from "./calendar";
import type { WorkContext, WorkRecord } from "./core";
import type { FollowupLevel, WaitingRule } from "./followup-versions";
import { slaDue } from "./sla-clock";

export interface FollowupStep {
  kind: "escalation" | "requester_reminder";
  episode: string;
  level: number;
  notifyId: string | null;
  label: string;
  dueAt: string | null;
}

/** Ticket changes and scheduler ticks update the same scheduled rows. Only a tick can fire one. */
export function scheduleFollowup(ctx: WorkContext, work: WorkRecord, row: FollowupStep) {
  return ctx.env.DB.prepare(`INSERT INTO work_followups(id,workspace_id,work_id,kind,episode,level,notify_id,label,next_due_at)
    SELECT ?,workspace_id,id,?,?,?,?,?,? FROM work_records
    WHERE workspace_id=? AND id=? AND revision=? AND assignee_id IS ? AND state IN ('open','paused')
    ON CONFLICT(workspace_id,work_id,kind,episode,level) DO UPDATE SET
    next_due_at=excluded.next_due_at,notify_id=excluded.notify_id,label=excluded.label WHERE work_followups.state='scheduled'`)
    .bind(id(), row.kind, row.episode, row.level, row.notifyId, row.label, row.dueAt,
      ctx.principal.workspaceId, work.id, work.revision, work.assignee_id);
}

export function stopFollowups(ctx: WorkContext, workId: string, at: string, reason: string, kind?: FollowupStep["kind"], episode?: string) {
  return ctx.env.DB.prepare(`UPDATE work_followups SET state='stopped',stopped_at=?,stop_reason=?,next_due_at=NULL
    WHERE workspace_id=? AND work_id=? AND state='scheduled'${kind ? " AND kind=?" : ""}${episode ? " AND episode=?" : ""}`)
    .bind(at, reason, ctx.principal.workspaceId, workId, ...(kind ? [kind] : []), ...(episode ? [episode] : []));
}

export function escalationStep(work: WorkRecord, rule: FollowupLevel, targetDue: string | null): FollowupStep {
  return {
    kind: "escalation", episode: rule.target, level: rule.level, label: rule.label,
    notifyId: rule.notify === "assignee" ? work.assignee_id : rule.notify,
    dueAt: targetDue && new Date(Date.parse(targetDue) + rule.offset_minutes * 60000).toISOString(),
  };
}

export function requesterReplied(work: WorkRecord, since: string, message: { author_id: string; visibility: string; source_key: string; created_at: string }) {
  return message.visibility === "public" && message.created_at > since &&
    (message.author_id === work.requester_id || message.author_id === work.beneficiary_id) &&
    !/^(transition|interpretation|followup):/.test(message.source_key);
}

/** The waiting rule runs from the original pause, independently of the suspended SLA. */
export function requesterSteps(work: WorkRecord, rule: WaitingRule, calendar: BusinessCalendar | null, pause: { id: string; paused_at: string }): FollowupStep[] {
  const day = calendar ? (calendar.endHour - calendar.startHour) * 60 : 1440;
  const step = (level: number, label: string, days: number): FollowupStep => ({
    kind: "requester_reminder", episode: pause.id, level, label, notifyId: work.requester_id,
    dueAt: slaDue(pause.paused_at, days * day, calendar, []),
  });
  return [step(1, "Reminder", rule.remind_business_days), step(2, "Resolve with disclosure", rule.resolve_business_days)];
}
