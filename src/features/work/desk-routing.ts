import {readHistoryEvent} from '../history/event';
import {ticketHistory} from './work-history';
import { notifyWorkAssignment } from './notification-port';
import {destinationAssignee} from './department-assignment';
import { departmentWorkBatch,workDepartmentStaffSql } from './department-spaces';
import { requireWorkDepartmentStaff } from './department-operations';
import { ApiError, now } from '../../platform/http';
import { currentWorkPrincipal } from './identity';
import { getWork, permit, type WorkContext, type WorkRecord } from './core';
import { businessMinuteTest, calendarFromRow } from './calendar';
import type { TicketClassification } from './classification-policy';
import { workflowNoticeStatement } from './notification-port';
import { activeWorkflowLeadSql, currentTicketWorkflow, latestWorkflowVersionSql, workflowMatches, workflowOwnerSql } from './ticket-workflow';

const itemSupportGroupSql = `SELECT s.group_id FROM work_support_groups s
  JOIN work_groups g ON g.workspace_id=s.workspace_id AND g.id=s.group_id
  WHERE s.workspace_id=? AND s.item_id=? AND g.department_id IS ?`;

function serviceItemId(work: WorkRecord): string | null {
  const serviceId = JSON.parse(work.context_json || '{}')?.serviceId;
  return typeof serviceId === 'string' ? serviceId : null;
}

/** The classification transaction commits placement and the portal receipt together. */
export async function prepareClassificationRouting(ctx: WorkContext, work: WorkRecord, classification: TicketClassification, at: string) {
  if (work.group_id || work.assignee_id || work.department_id || work.sensitivity !== 'normal'
      || JSON.parse(work.protected_departments_json ?? '[]').length || ['closed', 'cancelled'].includes(work.state)) return null;
  const rule = await currentTicketWorkflow(ctx);
  const statements: D1PreparedStatement[] = [];
  const { workspace_id: workspaceId, id: workId } = work;
  const version = { sql: `(${latestWorkflowVersionSql})=?`, values: [workspaceId, rule?.version ?? 0] };
  if (!rule?.publishedBy || !rule.leadId || !workflowMatches(rule, classification)) return { fence: version, statements };
  const group = await routingGroup(ctx, work, rule.groupId);
  if (!group) return { fence: version, statements };

  const assigneeId = await pickAgent(ctx, group, null, work);
  // A simultaneous placement or group edit must not reuse the selected turn.
  const fence = {
    sql: `${version.sql} AND EXISTS(SELECT 1 FROM work_groups WHERE workspace_id=? AND id=? AND department_id IS NULL
      AND assignment=? AND max_open IS ? AND last_assignee_id IS ?)`,
    values: [...version.values, workspaceId, group.id, group.assignment, group.max_open, group.last_assignee_id],
  };
  if (assigneeId) {
    fence.sql += ` AND EXISTS(SELECT 1 FROM work_group_members gm JOIN memberships s
      ON s.workspace_id=gm.workspace_id AND s.user_id=gm.user_id AND s.active=1
      WHERE gm.workspace_id=? AND gm.group_id=? AND gm.user_id=? AND ${routingAgentRoleSql}
      AND (? IS NULL OR (SELECT COUNT(*) FROM work_records assigned WHERE assigned.workspace_id=gm.workspace_id
        AND assigned.assignee_id=gm.user_id AND assigned.state NOT IN ('closed','cancelled')) < ?))`;
    fence.values.push(workspaceId, group.id, assigneeId, group.max_open, group.max_open);
  }
  statements.push(
    ctx.env.DB.prepare(`UPDATE work_records SET group_id=?,assignee_id=?,revision=revision+1,updated_at=?
      WHERE workspace_id=? AND id=? AND changes()=1
        AND NOT EXISTS(${itemSupportGroupSql})
        AND EXISTS(${workflowOwnerSql}) AND EXISTS(${activeWorkflowLeadSql()})
        AND EXISTS(SELECT 1 FROM work_ticket_workflow_versions WHERE workspace_id=? AND version=? AND published_by=? AND lead_id=?)
        AND NOT EXISTS(SELECT 1 FROM work_ticket_workflow_notices WHERE workspace_id=? AND work_id=?)
        AND NOT EXISTS(SELECT 1 FROM workspace_settings WHERE workspace_id=? AND json_extract(settings_json,'$.executionHeld')=1)
        AND NOT EXISTS(SELECT 1 FROM adoption_holds WHERE workspace_id=? AND state='held')
        AND NOT EXISTS(SELECT 1 FROM adoption_ownership WHERE workspace_id=? AND resource=? AND action='notification.send'
          AND (executor<>'linen' OR state<>'active' OR source_id IS NOT NULL))`)
      .bind(group.id, assigneeId, at, workspaceId, workId, workspaceId, serviceItemId(work), null, workspaceId, rule.publishedBy,
        workspaceId, rule.groupId, rule.leadId, workspaceId, rule.version, rule.publishedBy, rule.leadId,
        workspaceId, workId, workspaceId, workspaceId, workspaceId, workId),
    workflowNoticeStatement(ctx, workId, rule.version, rule.leadId, at),
    ticketHistory(ctx, work, 'work.routed', { group: null, assignee: null, method: null }, { group: group.id, assignee: assigneeId, method: group.assignment }, at, {
      actor: { kind: 'rule', id: `ticket-workflow:${rule.version}`, name: `Ticket workflow version ${rule.version}`, initiatedBy: ctx.principal.userId },
    }),
    recordLastAssignee(ctx, group.id, assigneeId),
  );
  return { fence, statements };
}

/** DESK-003: routing places a ticket in one accountable group and, by that group's method, assigns an available agent.
 * The impacted configuration item's or business service's support group comes first; otherwise the first owner-ordered
 * rule whose every condition matches (category, requester, requester group) decides; otherwise nothing changes. */
type Trigger = 'created' | 'classified' | 'agent';
interface Target { groupId: string; ruleId?: string; itemId?: string; skill: string | null }
interface Member { user_id: string; calendar_json: string | null; skills_json: string | null; open: number }
interface RoutingGroup { id: string; department_id: string | null; assignment: string; max_open: number | null; last_assignee_id: string | null }
const routingAgentRoleSql = "EXISTS(SELECT 1 FROM json_each(s.roles_json) WHERE value IN ('operator','owner'))";

function routingGroup(ctx: WorkContext, work: WorkRecord, groupId: string) {
  return ctx.env.DB.prepare('SELECT id,department_id,assignment,max_open,last_assignee_id FROM work_groups WHERE workspace_id=? AND id=? AND department_id IS ?')
    .bind(work.workspace_id, groupId, work.department_id ?? null).first<RoutingGroup>();
}

function recordLastAssignee(ctx: WorkContext, groupId: string, assigneeId: string | null) {
  return ctx.env.DB.prepare('UPDATE work_groups SET last_assignee_id=COALESCE(?,last_assignee_id) WHERE workspace_id=? AND id=? AND changes()>0')
    .bind(assigneeId, ctx.principal.workspaceId, groupId);
}

async function target(ctx: WorkContext, work: WorkRecord): Promise<Target | null> {
  const db = ctx.env.DB, w = work.workspace_id;
  const itemId = serviceItemId(work);
  if (itemId !== null) {
    const support = await db.prepare(itemSupportGroupSql)
      .bind(w, itemId,work.department_id??null).first<{ group_id: string }>();
    if (support) return { groupId: support.group_id, itemId, skill: null };
  }
  const rule = await db.prepare(`SELECT r.id,r.group_id,r.skill FROM work_routing_rules r WHERE r.workspace_id=? AND r.department_id IS ?
      AND (r.category IS NULL OR r.category=(SELECT json_extract(c.current_json,'$.category') FROM work_classifications c WHERE c.workspace_id=r.workspace_id AND c.work_id=?))
      AND (r.requester_id IS NULL OR r.requester_id=?)
      AND (r.requester_group_id IS NULL OR EXISTS(SELECT 1 FROM work_requester_groups g, json_each(g.members_json) m WHERE g.workspace_id=r.workspace_id AND g.id=r.requester_group_id AND m.value=?))
    ORDER BY r.position LIMIT 1`).bind(w,work.department_id??null, work.id, work.requester_id, work.requester_id).first<{ id: string; group_id: string; skill: string | null }>();
  return rule ? { groupId: rule.group_id, ruleId: rule.id, skill: rule.skill } : null;
}

/** The group's members in round-robin order (joined first), after the group's last automatic assignee. */
async function pickAgent(ctx: WorkContext, group: RoutingGroup, skill: string | null,work:WorkRecord) {
  if (group.assignment === 'none') return null;
  const members = (await ctx.env.DB.prepare(`SELECT m.user_id,
      (SELECT json_object('timezone',c.timezone,'weekdays_json',c.weekdays_json,'start_hour',c.start_hour,'end_hour',c.end_hour,'holidays_json',c.holidays_json,'holiday_catalog',c.holiday_catalog)
        FROM work_agent_routing a JOIN work_calendars c ON c.workspace_id=a.workspace_id AND c.id=a.calendar_id WHERE a.workspace_id=m.workspace_id AND a.user_id=m.user_id) calendar_json,
      (SELECT a.skills_json FROM work_agent_routing a WHERE a.workspace_id=m.workspace_id AND a.user_id=m.user_id) skills_json,
      (SELECT COUNT(*) FROM work_records r WHERE r.workspace_id=m.workspace_id AND r.assignee_id=m.user_id AND r.state NOT IN ('closed','cancelled')) open
    FROM work_group_members m JOIN memberships s ON s.workspace_id=m.workspace_id AND s.user_id=m.user_id AND s.active=1
      AND ${routingAgentRoleSql}
    WHERE m.workspace_id=? AND m.group_id=? AND EXISTS(SELECT 1 FROM work_records w WHERE w.workspace_id=m.workspace_id AND w.id=? AND ${workDepartmentStaffSql('w','s')}) ORDER BY m.added_at,m.user_id`).bind(ctx.principal.workspaceId, group.id,work.id).all<Member>()).results;
  const start = members.findIndex((m) => m.user_id === group.last_assignee_id) + 1, t = Date.now();
  const ordered = [...members.slice(start), ...members.slice(0, start)];
  const available = ordered.filter((m) =>
    (!m.calendar_json || businessMinuteTest(calendarFromRow(JSON.parse(m.calendar_json)))(t)) &&
    (!skill || (JSON.parse(m.skills_json || '[]') as string[]).includes(skill)) &&
    (group.max_open === null || m.open < group.max_open));
  if (group.assignment === 'load') return available.reduce<Member | null>((best, m) => (!best || m.open < best.open ? m : best), null)?.user_id ?? null;
  return available[0]?.user_id ?? null;
}

async function route(ctx: WorkContext, work: WorkRecord, trigger: Trigger) {
  if (['closed', 'cancelled'].includes(work.state)) return null;
  const to = await target(ctx, work);
  if (!to) return null;
  const group = await routingGroup(ctx, work, to.groupId);
  if (!group) return null;
  // Restricted and HR tickets are never handed to an agent automatically: only their own readers decide who works them.
  const assigneeId = work.sensitivity === 'normal' ? await pickAgent(ctx, group, to.skill,work) : null;
  const t = now(), db = ctx.env.DB;
  const detail={trigger,from:{groupId:work.group_id??null,assigneeId:work.assignee_id},to:{groupId:group.id,assigneeId},...(to.ruleId?{ruleId:to.ruleId}:{itemId:to.itemId}),method:group.assignment,...(assigneeId||group.assignment==='none'||work.sensitivity!=='normal'?{}:{unassigned:'no_available_agent'})};
  const assignment=destinationAssignee(ctx,assigneeId,work.department_id??null,work.protected_departments_json??'[]',work.sensitivity,group.id);
  const statements = [
    db.prepare(`UPDATE work_records SET group_id=?,assignee_id=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=? AND revision=? AND department_id IS ? AND protected_departments_json=? AND (? IS NULL OR EXISTS(${assignment.sql}))`)
      .bind(group.id, assigneeId, t, work.workspace_id, work.id, work.revision,group.department_id,work.protected_departments_json??'[]',assigneeId,...assignment.bindings),
    ticketHistory(ctx,work,'work.routed',{group:work.group_id??null,assignee:work.assignee_id,method:null},{group:group.id,assignee:assigneeId,method:group.assignment},t,{contextFields:['group'],actor:{kind:'rule',id:to.ruleId??to.itemId??group.id,name:to.ruleId??'Support group routing',initiatedBy:ctx.principal.userId}}),
    recordLastAssignee(ctx, group.id, assigneeId),
  ];
  const [changed]=trigger==='agent'?await departmentWorkBatch(ctx,work,statements,'staff'):await db.batch(statements);
  if (!changed.meta.changes) return null;
  await notifyWorkAssignment(ctx, work, { groupId: group.id, assigneeId });
  return detail;
}

/** Routes a ticket Linen just created or classified while it has no accountable group; a concurrent change wins. */
export async function routeUnplaced(ctx: WorkContext, workId: string, trigger: Exclude<Trigger, 'agent'>) {
  const work = await ctx.env.DB.prepare('SELECT * FROM work_records WHERE workspace_id=? AND id=?')
    .bind(ctx.principal.workspaceId, workId).first<WorkRecord>();
  if (work && !work.group_id) await route(ctx, work, trigger);
}

/** An agent asks Linen to route a ticket again, at the revision they read. */
export async function rerouteWork(ctx: WorkContext, workId: string, body: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner', 'operator']);
  const work = await getWork(ctx, workId);
  await requireWorkDepartmentStaff(ctx,work);
  if (body.revision !== work.revision) throw new ApiError(409, 'revision_conflict', 'Work changed; refresh before routing');
  const routed = await route(ctx, work, 'agent');
  if (!routed) throw new ApiError(422, 'no_route', 'No support group or routing rule matches this ticket');
  return { routing: routed, work: await getWork(ctx, workId) };
}

/** Every placement and reassignment of a ticket, oldest first: routing, group placement and manual assignment. */
export async function assignmentHistory(ctx: WorkContext, workId: string) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner', 'operator']);
  await requireWorkDepartmentStaff(ctx,await getWork(ctx, workId));
  const rows = (await ctx.env.DB.prepare(`SELECT id,action,actor_id,detail_json,created_at FROM audit_events WHERE workspace_id=? AND target=?
    AND action IN ('work.routed','work.group_set','work.assigned') ORDER BY created_at,rowid`).bind(ctx.principal.workspaceId, workId)
    .all<{ id:string; action: string; actor_id: string; detail_json: string; created_at: string }>()).results;
  return {items:await Promise.all(rows.map(async r=>{
    const projected=await readHistoryEvent(ctx,r.action,r.detail_json,r.actor_id,r.id),values=Object.fromEntries(projected.changes.map(c=>[c.field,c]));
    if(!('actor' in projected)&&!projected.redacted)return {action:r.action,actorId:r.actor_id,at:r.created_at,...JSON.parse(r.detail_json)};
    return {action:r.action,actorId:'actor' in projected?projected.actor?.id:r.actor_id,at:r.created_at,
      from:{groupId:values.group?.before??null,assigneeId:values.assignee?.before??null},to:{groupId:values.group?.after??null,assigneeId:values.assignee?.after??null},method:values.method?.after??null,changes:projected.changes,...(projected.redacted?{redacted:projected.redacted,redactedAt:projected.redactedAt}:{})};
  }))};
}
