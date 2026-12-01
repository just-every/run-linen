import { ApiError, id, now, requiredString } from '../../platform/http';
import { categories, priorities, type TicketClassification } from './classification-policy';
import { permit, type WorkContext } from './core';
import { currentWorkPrincipal } from './identity';

type Conditions = Pick<TicketClassification, 'category' | 'priority'>;
interface Destination { groupId: string; groupName: string; leadId: string; leadName: string }
export interface TicketWorkflow extends Conditions {
  version: number;
  groupId: string;
  leadId: string | null;
  publishedBy: string | null;
}
export interface TicketWorkflowSettings { current: TicketWorkflow | null; destinations: Destination[] }

const ownerRole = "EXISTS(SELECT 1 FROM json_each(roles_json) WHERE value='owner')";
const staffRole = "EXISTS(SELECT 1 FROM json_each(roles_json) WHERE value IN ('owner','operator'))";
const workflowLeadJoins = `FROM work_groups g
  JOIN work_group_members gm ON gm.workspace_id=g.workspace_id AND gm.group_id=g.id AND gm.lead=1
  JOIN memberships m ON m.workspace_id=gm.workspace_id AND m.user_id=gm.user_id AND m.active=1`;
export function activeWorkflowLeadSql(workspace = '?', group = '?', lead = '?') {
  return `SELECT 1 ${workflowLeadJoins}
    WHERE g.workspace_id=${workspace} AND g.id=${group} AND gm.user_id=${lead}
      AND g.department_id IS NULL AND ${staffRole}`;
}
export const workflowOwnerSql = `SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=? AND active=1 AND ${ownerRole}`;
export const latestWorkflowVersionSql = 'SELECT COALESCE(MAX(version),0) FROM work_ticket_workflow_versions WHERE workspace_id=?';

export function currentTicketWorkflow(ctx: WorkContext) {
  return ctx.env.DB.prepare(`SELECT version,category,priority,group_id groupId,lead_id leadId,published_by publishedBy
    FROM work_ticket_workflow_versions WHERE workspace_id=? ORDER BY version DESC LIMIT 1`)
    .bind(ctx.principal.workspaceId).first<TicketWorkflow>();
}

async function requireOwner(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner']);
}

async function workflowDestinations(ctx: WorkContext) {
  return (await ctx.env.DB.prepare(`SELECT g.id groupId,g.name groupName,u.id leadId,u.name leadName
    ${workflowLeadJoins}
    JOIN users u ON u.id=m.user_id
    WHERE g.workspace_id=? AND g.department_id IS NULL AND ${staffRole}
    ORDER BY g.name,u.name,u.id`).bind(ctx.principal.workspaceId).all<Destination>()).results;
}

export async function ticketWorkflowSettings(ctx: WorkContext): Promise<TicketWorkflowSettings> {
  await requireOwner(ctx);
  const [current, destinations] = await Promise.all([currentTicketWorkflow(ctx), workflowDestinations(ctx)]);
  return { current, destinations };
}

function conditions(input: unknown): Conditions {
  const candidate = input as Partial<Conditions> | null;
  const priority = priorities.find(value => value === candidate?.priority);
  if (!candidate || typeof candidate.category !== 'string' || !Object.hasOwn(categories, candidate.category) || !priority) {
    throw new ApiError(422, 'workflow_conditions', 'Choose a ticket category and priority');
  }
  return { category: candidate.category, priority };
}

async function draft(ctx: WorkContext, body: Record<string, unknown>) {
  const match = conditions(body);
  const groupId = requiredString(body.groupId, 'groupId'), leadId = requiredString(body.leadId, 'leadId');
  const destination = (await workflowDestinations(ctx)).find(group => group.groupId === groupId && group.leadId === leadId);
  if (!destination) throw new ApiError(422, 'workflow_destination', 'Choose a workspace support group and one of its active leads');
  return { ...match, ...destination };
}

export function workflowMatches(rule: Conditions, ticket: Conditions) {
  return rule.category === ticket.category && rule.priority === ticket.priority;
}

export async function previewTicketWorkflow(ctx: WorkContext, body: Record<string, unknown>) {
  await requireOwner(ctx);
  const rule = await draft(ctx, body);
  return workflowMatches(rule, conditions(body.sample))
    ? { matches: true, groupName: rule.groupName, leadName: rule.leadName }
    : { matches: false };
}

export async function publishTicketWorkflow(ctx: WorkContext, body: Record<string, unknown>) {
  await requireOwner(ctx);
  const rule = await draft(ctx, body);
  const expected = body.expectedVersion;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected + 1) || expected < 0) {
    throw new ApiError(422, 'workflow_version', 'Send the version you reviewed');
  }
  const { workspaceId, userId } = ctx.principal, db = ctx.env.DB, version = expected + 1, at = now();
  const [published] = await db.batch([
    db.prepare(`INSERT INTO work_ticket_workflow_versions(workspace_id,version,category,priority,group_id,lead_id,published_by,published_at)
      SELECT ?,?,?,?,?,?,?,? WHERE ?=(${latestWorkflowVersionSql})
        AND EXISTS(${workflowOwnerSql}) AND EXISTS(${activeWorkflowLeadSql()})`)
      .bind(workspaceId, version, rule.category, rule.priority, rule.groupId, rule.leadId, userId, at,
        expected, workspaceId, workspaceId, userId, workspaceId, rule.groupId, rule.leadId),
    db.prepare("INSERT INTO audit_events SELECT ?,?,?,'work.ticket_workflow_published',?,?,? WHERE changes()=1")
      .bind(id(), workspaceId, userId, 'ticket-workflow', JSON.stringify({ version, category: rule.category, priority: rule.priority }), at),
  ]);
  if (!published.meta.changes) throw new ApiError(409, 'workflow_changed', 'The workflow or its destination changed. Reload before publishing.');
  return { version };
}
