import { followupConfiguration, type FollowupLevel as Level, type WaitingRule } from "./followup-versions";
import { escalationStep, requesterReplied, requesterSteps, scheduleFollowup, stopFollowups, type FollowupStep } from "./followup-plan";
import { ApiError, id, now, requiredString } from "../../platform/http";
import { currentWorkPrincipal } from "./identity";
import { getWork, permit, transitionWork, type WorkContext, type WorkRecord } from "./core";
import { slaFor } from "./sla-policies";
import { closeResolution } from "./desk-fields";
import type { SlaTargetState } from "./sla-clock";
import { slaTime } from "./sla-time";
import type { BusinessCalendar } from "./calendar";

/** DESK-005 and DESK-021: multi-level escalation around SLA targets and the awaiting-requester reminder rule.
 * Each escalation or reminder is a persisted row with its next due time; the scheduler tick fires
 * due rows and stops rows whose obligation is satisfied. */
const targets = ["first_response", "resolution"] as const;
const OFFSET_LIMIT = 10080;
interface Followup { id: string; kind: string; episode: string; level: number; state: string; next_due_at: string | null }
const activeOperator = "SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=? AND active=1 AND EXISTS(SELECT 1 FROM json_each(roles_json) WHERE value IN ('owner','operator'))";

export async function saveEscalationLevel(ctx: WorkContext, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  const target = input.target as string, level = input.level as number, offset = input.offsetMinutes as number;
  if (!targets.includes(target as never)) throw new ApiError(422, "escalation_target", "Escalate on first response or resolution");
  if (!Number.isInteger(level) || level < 1 || level > 5) throw new ApiError(422, "escalation_level", "Level must be 1 to 5");
  if (!Number.isInteger(offset) || Math.abs(offset) > OFFSET_LIMIT)
    throw new ApiError(422, "escalation_offset", "Offset is whole minutes from the due time, at most one week before or after");
  const label = requiredString(input.label, "label", 80), notify = requiredString(input.notify, "notify", 200);
  if (notify !== "assignee" && !(await ctx.env.DB.prepare(activeOperator).bind(ctx.principal.workspaceId, notify).first()))
    throw new ApiError(422, "escalation_notify", "Notify the assignee or an active owner or operator");
  const at = now(), levelId = id();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("INSERT INTO work_escalation_levels(id,workspace_id,target,level,offset_minutes,notify,label,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,target,level) DO UPDATE SET offset_minutes=excluded.offset_minutes,notify=excluded.notify,label=excluded.label,revision=work_escalation_levels.revision+1,created_by=excluded.created_by,created_at=excluded.created_at")
      .bind(levelId, ctx.principal.workspaceId, target, level, offset, notify, label, ctx.principal.userId, at),
    ctx.env.DB.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)")
      .bind(id(), ctx.principal.workspaceId, ctx.principal.userId, "work.escalation_level_saved", `${target}:${level}`, JSON.stringify({ offsetMinutes: offset, notify, label }), at),
  ]);
  return listEscalationLevels(ctx);
}

export async function listEscalationLevels(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "operator", "auditor"]);
  const ws = ctx.principal.workspaceId;
  const [levels, rule] = await Promise.all([
    ctx.env.DB.prepare("SELECT id,target,level,offset_minutes,notify,label FROM work_escalation_levels WHERE workspace_id=? ORDER BY target,level").bind(ws).all<Level>(),
    ctx.env.DB.prepare("SELECT remind_business_days,resolve_business_days,revision FROM work_waiting_rules WHERE workspace_id=?").bind(ws).first(),
  ]);
  return { levels: levels.results, waitingRule: rule };
}

export async function saveWaitingRule(ctx: WorkContext, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  const remind = input.remindBusinessDays as number, resolve = input.resolveBusinessDays as number;
  if (!Number.isInteger(remind) || !Number.isInteger(resolve) || remind < 1 || resolve <= remind || resolve > 30)
    throw new ApiError(422, "waiting_rule", "Remind after 1 or more business days and resolve later, within 30");
  const at = now();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("INSERT INTO work_waiting_rules(workspace_id,remind_business_days,resolve_business_days,updated_by,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET remind_business_days=excluded.remind_business_days,resolve_business_days=excluded.resolve_business_days,revision=work_waiting_rules.revision+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at")
      .bind(ctx.principal.workspaceId, remind, resolve, ctx.principal.userId, at),
    ctx.env.DB.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)")
      .bind(id(), ctx.principal.workspaceId, ctx.principal.userId, "work.waiting_rule_saved", ctx.principal.workspaceId, JSON.stringify({ remindBusinessDays: remind, resolveBusinessDays: resolve }), at),
  ]);
  return listEscalationLevels(ctx);
}

export async function readFollowups(ctx: WorkContext, workId: string) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "operator", "auditor"]);
  await getWork(ctx, workId);
  return { configuration:await followupConfiguration(ctx,workId),items: (await ctx.env.DB.prepare("SELECT f.*,u.name notify_name FROM work_followups f LEFT JOIN users u ON u.id=f.notify_id WHERE f.workspace_id=? AND f.work_id=? ORDER BY f.kind,f.level")
    .bind(ctx.principal.workspaceId, workId).all()).results };
}

const zoneTime = (value: string, calendar: BusinessCalendar | null) => slaTime(value, calendar?.timezone);

async function upsert(ctx: WorkContext, work: WorkRecord, row: FollowupStep) {
  await scheduleFollowup(ctx, work, row).run();
  return ctx.env.DB.prepare("SELECT * FROM work_followups WHERE workspace_id=? AND work_id=? AND kind=? AND episode=? AND level=?")
    .bind(ctx.principal.workspaceId, work.id, row.kind, row.episode, row.level).first<Followup>();
}
/** A tick can claim only the schedule and ticket revision it evaluated. */
function claim(ctx: WorkContext, work: WorkRecord, row: Followup, at: string) {
  return ctx.env.DB.prepare(`UPDATE work_followups SET state='fired',fired_at=?
    WHERE workspace_id=? AND work_id=? AND id=? AND state='scheduled' AND next_due_at=? AND next_due_at<=?
    AND EXISTS (SELECT 1 FROM work_records w WHERE w.workspace_id=work_followups.workspace_id
      AND w.id=work_followups.work_id AND w.revision=? AND w.state IN ('open','paused'))`)
    .bind(at, ctx.principal.workspaceId, work.id, row.id, row.next_due_at, at, work.revision);
}

/** A failed note leaves the step eligible for retry. A second tick that loses
 * the claim inserts nothing, even when both ticks use the same instant. */
async function fireNote(ctx: WorkContext, work: WorkRecord, row: Followup, visibility: "public" | "private", body: string, at: string) {
  await ctx.env.DB.batch([
    claim(ctx, work, row, at),
    ctx.env.DB.prepare(`INSERT INTO work_messages(id,workspace_id,work_id,author_id,visibility,body,source_key,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE changes()=1`)
      .bind(id(), ctx.principal.workspaceId, work.id, ctx.principal.userId, visibility, body, `followup:${row.id}`, at),
  ]);
}

async function escalate(ctx: WorkContext, work: WorkRecord, levels: Level[], sla: NonNullable<Awaited<ReturnType<typeof slaFor>>>, at: string) {
  const zone = sla.policy.calendar;
  for (const target of targets) {
    const state: SlaTargetState = target === "first_response" ? sla.firstResponse : sla.resolution;
    if (state.metAt) { await stopFollowups(ctx, work.id, at, "target met", "escalation", target).run(); continue; }
    for (const level of levels.filter((l) => l.target === target)) {
      const step = escalationStep(work, level, state.dueAt);
      const { notifyId } = step;
      const row = await upsert(ctx, work, step);
      if (!row || row.state !== "scheduled" || !row.next_due_at || row.next_due_at > at) continue;
      const person = notifyId ? (await ctx.env.DB.prepare("SELECT name FROM users WHERE id=?").bind(notifyId).first<{ name: string }>())?.name ?? notifyId : null;
      const when = state.dueAt! < at ? `breached at ${zoneTime(state.dueAt!, zone)}` : `due ${zoneTime(state.dueAt!, zone)}`;
      await fireNote(ctx, work, row, "private",
        `Level ${level.level} escalation (${level.label}${person ? `: ${person}` : ": no agent is assigned"}): ${target === "first_response" ? "first response" : "resolution"} ${when} under ${sla.policy.name}.`, at);
    }
  }
}

async function remindRequester(ctx: WorkContext, work: WorkRecord, rule: WaitingRule, calendar: BusinessCalendar | null, messages: { author_id: string; visibility: string; source_key: string; created_at: string }[], at: string) {
  const pause = await ctx.env.DB.prepare("SELECT id,waiting_on,paused_at FROM work_sla_pauses WHERE workspace_id=? AND work_id=? AND resumed_at IS NULL ORDER BY paused_at DESC LIMIT 1")
    .bind(ctx.principal.workspaceId, work.id).first<{ id: string; waiting_on: string | null; paused_at: string }>();
  if (work.state !== "paused" || pause?.waiting_on !== "requester") { await stopFollowups(ctx, work.id, at, "no longer awaiting the requester", "requester_reminder").run(); return; }
  const replied = messages.some(m => requesterReplied(work, pause.paused_at, m));
  if (replied) {
    await upsert(ctx, work, { kind: "requester_reminder", episode: pause.id, level: 1, notifyId: work.requester_id, label: "Reminder", dueAt: null });
    await upsert(ctx, work, { kind: "requester_reminder", episode: pause.id, level: 2, notifyId: work.requester_id, label: "Resolve with disclosure", dueAt: null });
    await stopFollowups(ctx, work.id, at, "requester replied", "requester_reminder", pause.id).run();
    return;
  }
  const [remindStep, resolveStep] = requesterSteps(work, rule, calendar, pause);
  const resolveAt = resolveStep.dueAt!;
  const reminder = await upsert(ctx, work, remindStep);
  const resolve = await upsert(ctx, work, resolveStep);
  if (reminder?.state === "scheduled" && reminder.next_due_at && reminder.next_due_at <= at)
    await fireNote(ctx, work, reminder, "public",
      `Reminder: we are waiting for your reply. If we do not hear from you by ${zoneTime(resolveAt, calendar)}, this request will be resolved; you can reply or reopen it at any time.`, at);
  if (resolve?.state !== "scheduled" || resolve.next_due_at! > at || reminder?.state === "scheduled") return;
  const notes = `Resolved without a reply: no reply arrived within ${rule.resolve_business_days} business days of our question on ${zoneTime(pause.paused_at, calendar)}, after a reminder. Reply or reopen to continue.`;
  // DESK-023: the automatic close meets the same resolution rule before it is claimed, with the No response code.
  await closeResolution(ctx, work, "No response", notes, at);
  if ((await claim(ctx, work, resolve, at).run()).meta.changes)
    await transitionWork(ctx, work.id, work.revision, "close", notes, undefined, undefined, { resolutionCode: "No response" });
}

/** Scheduler duty: plan, fire and stop escalations and requester reminders on open and paused tickets. */
export async function processFollowups(ctx: WorkContext, at = now()) {
  const ws = ctx.principal.workspaceId;
  const [levels, rule] = await Promise.all([
    ctx.env.DB.prepare("SELECT * FROM work_escalation_levels WHERE workspace_id=? ORDER BY level").bind(ws).all<Level>(),
    ctx.env.DB.prepare("SELECT remind_business_days,resolve_business_days FROM work_waiting_rules WHERE workspace_id=?").bind(ws).first<{ remind_business_days: number; resolve_business_days: number }>(),
  ]);
  const works = (await ctx.env.DB.prepare("SELECT * FROM work_records WHERE workspace_id=? AND state IN ('open','paused') ORDER BY created_at LIMIT 500")
    .bind(ws).all<WorkRecord>()).results;
  const results = [];
  for (const work of works) {
    try {
      const sla = await slaFor(ctx, work, at);
      const configuration=await followupConfiguration(ctx,work.id,{levels:levels.results,waitingRule:rule});
      if (sla && configuration.levels.length) await escalate(ctx, work, configuration.levels, sla, at);
      if (configuration.waitingRule) {
        const messages = sla?.messages ?? (await ctx.env.DB.prepare("SELECT author_id,visibility,source_key,created_at FROM work_messages WHERE workspace_id=? AND work_id=?").bind(ws, work.id).all<any>()).results;
        await remindRequester(ctx, work, configuration.waitingRule, sla?.policy.calendar ?? null, messages, at);
      }
      results.push({ workId: work.id, state: "checked" });
    } catch (error) {
      results.push({ workId: work.id, state: "failed", error: error instanceof ApiError ? error.code : "error" });
    }
  }
  // Closed or cancelled tickets satisfy every remaining obligation.
  await ctx.env.DB.prepare("UPDATE work_followups SET state='stopped',stopped_at=?,stop_reason='ticket closed',next_due_at=NULL WHERE workspace_id=? AND state='scheduled' AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND state IN ('closed','cancelled'))")
    .bind(at, ws, ws).run();
  return results;
}
