import { isArchiveAlias } from '../history/archive-identities.mjs';
import { readHistoryEvent, type HistoryProjection } from '../history/event';
import type { Env } from '../../platform/types';
import { ApiError, now } from '../../platform/http';
import { categories, levels, ticketTypes } from '../work/classification-policy';
import { readAuditHistory, historyPolicyStatements, type AuditHistory } from '../history/archive';
import { slaFrom, slaStatements, type Binding, type Clock, type Message as SlaMessage } from '../work/sla-policies';
import type { SlaPause, SlaTargetState } from '../work/sla-clock';
import { classifiedDropdownStatement, dropdownValue, type ClassifiedDropdown } from './field-classification';

export interface Reader { workspace_id: string; principal_id: string }
interface Message { id: string; author_id: string | null; visibility: string; body: string; created_at: string }
interface StoredMessage extends SlaMessage { id: string; work_id: string; erased: number; body: string | null }
interface Audit extends AuditHistory { created_at: string }
interface Details { requester_name: string | null; beneficiary_name: string | null; group_label: string | null;
  priority: unknown; impact: unknown; urgency: unknown; category: unknown; subcategory: unknown; service_id: string | null; service_label: string | null }
interface Change { field: string; before: unknown; after: unknown; custom?: boolean }
interface SafeChange { field: string; field_id?: string; before: string | null; after: string | null }
const actions = ['work.classification_overridden', 'work.classification_proposed', 'work.routed', 'work.group_set',
  'work.assigned', 'work.scenario_run', 'work.field_set', 'work.transitioned',
  'work.imported_field', 'work.merged', 'work.duplicate_merged', 'work.split', 'work.split_created', 'work.parent_set', 'work.linked'];
const arrayChanges = ['work.scenario_run', 'work.merged', 'work.duplicate_merged', 'work.split',
  'work.split_created', 'work.parent_set', 'work.linked'];

/** Projection is not authorization: callers must first check live credentials,
 * queue grants (or own-created get/search), erasure/withholding and sensitivity,
 * then recheck those boundaries after asynchronous reads and at each commit. */
function recordBoundary(credential: Reader, row: any) {
  if (!row || row.workspace_id !== credential.workspace_id || row.sensitivity !== 'normal')
    throw new ApiError(404, 'not_found', 'Ticket not found');
}
const selected = (value: unknown, allowed: readonly string[]) =>
  typeof value === 'string' && allowed.includes(value) ? value : null;
const scalar = (value: unknown) => typeof value === 'string' ? value : null;
function fieldsFor(fields: ClassifiedDropdown[], kind: string) {
  const type = kind === 'request' ? 'service_request' : kind;
  return fields.filter(field => (JSON.parse(field.kinds_json) as string[]).includes(type));
}

/** An author stays unlinkable once erased, whichever ledger recorded it. */
const erasedPerson = (person: string, workspace: string) => `(${person}='[erased]'
  OR ${person} IN (SELECT user_id FROM platform_identity_erasures WHERE workspace_id=${workspace} AND user_id IS NOT NULL)
  OR ${person} IN (SELECT person_id FROM work_erasure WHERE workspace_id=${workspace}))`;
const inList = (column: string, list: string) => `${column} IN (SELECT value FROM json_each(${list}))`;
function byWork<T extends { work_id: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.get(row.work_id)?.push(row) ?? groups.set(row.work_id, [row]);
  return groups;
}

function target(value: SlaTargetState) {
  return { target: value.target, startedAt: value.startedAt, dueAt: value.dueAt, metAt: value.metAt,
    state: value.state, breachedAt: value.breachedAt };
}
function safeSla(row: any, clock: Clock | undefined, pauses: SlaPause[], messages: SlaMessage[], at: string, bindings: Map<string, Binding>) {
  // Reuse the native arithmetic; its internal message metadata, policy name,
  // calendar/location and named custom statuses never leave this projection.
  if (!clock) return null;
  const sla = slaFrom(row, clock, pauses, messages, at, bindings);
  return {
    policy: { id: sla.policy.id, revision: sla.policy.revision, hours: sla.policy.hours,
      firstResponseMinutes: sla.policy.firstResponseMinutes, nextResponseMinutes: sla.policy.nextResponseMinutes,
      resolutionMinutes: sla.policy.resolutionMinutes, pauseOn: sla.policy.pauseOn.filter(value => ['requester', 'vendor'].includes(value)),
      boundAt: sla.policy.boundAt },
    firstResponse: target(sla.firstResponse), nextResponses: sla.nextResponses.map(target), resolution: target(sla.resolution),
    pauses: sla.pauses.map(pause => ({ waiting_on: selected(pause.waiting_on, ['requester', 'vendor']),
      paused_at: pause.paused_at, resumed_at: pause.resumed_at, stopsClock: pause.stopsClock })),
  };
}

/** Everything ticketViews needs for a group of tickets, for one D1 batch. Bodies leave the
 * database only for messages this reader may see; the clock needs the times of the rest. */
export function ticketStatements(db: D1Database, reader: Reader, ids: string) {
  const ws = reader.workspace_id;
  return [
    db.prepare(`SELECT w.id work_id,(SELECT name FROM users WHERE id=w.requester_id) requester_name,
      COALESCE((SELECT name FROM work_people WHERE workspace_id=w.workspace_id AND id=COALESCE(w.pending_person_id,w.beneficiary_id)),
        (SELECT name FROM users WHERE id=w.beneficiary_id)) beneficiary_name,g.name group_label,
      json_extract(c.current_json,'$.priority') priority,json_extract(c.current_json,'$.impact') impact,json_extract(c.current_json,'$.urgency') urgency,
      json_extract(c.current_json,'$.category') category,json_extract(c.current_json,'$.subcategory') subcategory,
      s.id service_id,json_extract(s.data_json,'$.name') service_label
      FROM work_records w LEFT JOIN work_groups g ON g.workspace_id=w.workspace_id AND g.id=w.group_id
      LEFT JOIN work_classifications c ON c.workspace_id=w.workspace_id AND c.work_id=w.id
      LEFT JOIN svc_records s ON s.id=json_extract(w.context_json,'$.serviceId') AND s.workspace_id=w.workspace_id AND s.kind='service' AND s.visibility<>'restricted'
      WHERE w.workspace_id=? AND ${inList('w.id', '?')}`).bind(ws, ids),
    classifiedDropdownStatement(db, ws),
    db.prepare(`SELECT v.work_id,v.field_id,v.value FROM work_field_values v JOIN work_custom_fields f
      ON f.workspace_id=v.workspace_id AND f.id=v.field_id WHERE v.workspace_id=? AND ${inList('v.work_id', '?')}
      AND f.privacy_class='nonpersonal' AND f.field_type='dropdown'`).bind(ws, ids),
    db.prepare(`SELECT m.id,m.work_id,m.author_id,${erasedPerson('m.author_id', '?1')} erased,m.visibility,m.source_key,m.created_at,
      CASE WHEN m.visibility='public' OR (m.visibility='private' AND m.author_id=?2) THEN m.body END body
      FROM work_messages m WHERE m.workspace_id=?1 AND ${inList('m.work_id', '?3')} ORDER BY m.created_at,m.rowid`).bind(ws, reader.principal_id, ids),
    ...slaStatements(db, ws, ids),
  ];
}

/** The only ticket payload used for MCP reads and search matching. Never spread
 * a work row, context, native conversation, classification or SLA response. */
export function ticketViews(reader: Reader, results: D1Result<any>[], at = now()) {
  const [details, fields, values, messages, clocks, pauses] = results.map(result => result.results);
  const detailOf = new Map<string, Details>(details.map(row => [row.work_id, row]));
  const clockOf = new Map<string, Clock>(clocks.map(row => [row.work_id, row]));
  const valuesOf = byWork<{ work_id: string; field_id: string; value: string }>(values);
  const messagesOf = byWork<StoredMessage>(messages), pausesOf = byWork<SlaPause & { work_id: string }>(pauses);
  const bindings = new Map<string, Binding>();
  function thread(row: any): Message[] {
    return (messagesOf.get(row.id) ?? []).filter(message => message.body !== null).map(message => ({ id: message.id,
      author_id: message.erased ? null : message.author_id, visibility: message.visibility, body: message.body!, created_at: message.created_at }));
  }
  function view(row: any) {
    recordBoundary(reader, row);
    const detail = detailOf.get(row.id), stored = valuesOf.get(row.id) ?? [];
    const category = selected(detail?.category, Object.keys(categories));
    const customFields = fieldsFor(fields, row.kind).map(field => ({ id: field.id, name: field.name, type: 'dropdown' as const,
      value: dropdownValue(field, stored.find(value => value.field_id === field.id)?.value ?? null) }));
    return {
      id: row.id, title: row.title, kind: row.kind, state: row.state, revision: row.revision,
      created_at: row.created_at, updated_at: row.updated_at, closed_at: row.closed_at ?? null,
      paused_at: row.paused_at ?? null, response_at: row.response_at ?? null, resolution_at: row.resolution_at ?? null,
      requester: { id: row.requester_id, name: detail?.requester_name ?? null },
      beneficiary: { id: row.beneficiary_id, name: detail?.beneficiary_name ?? null },
      // The caller withholds group_id from a reader who may not see the desk's queues.
      group: row.group_id && detail?.group_label != null ? { id: row.group_id, label: detail.group_label } : null,
      priority: selected(detail?.priority, ['P1', 'P2', 'P3', 'P4']),
      impact: selected(detail?.impact ?? row.impact, [...levels, 'individual']), urgency: selected(detail?.urgency, levels),
      category: category ? { id: category, label: category } : null,
      subcategory: category ? selected(detail?.subcategory, categories[category as keyof typeof categories]) : null,
      service: detail?.service_id ? { id: detail.service_id, label: detail.service_label } : null,
      sla: safeSla(row, clockOf.get(row.id), pausesOf.get(row.id) ?? [], messagesOf.get(row.id) ?? [], at, bindings),
      custom_fields: customFields.filter(field => field.value !== undefined),
      messages: thread(row).map(message => ({ id: message.id, author_id: message.author_id,
        ...(message.author_id === null ? { author: 'Erased person' } : {}),
        visibility: message.visibility, body: message.body, created_at: message.created_at })),
    };
  }
  return { view, thread, fields: fields as ClassifiedDropdown[] };
}
export type TicketView = ReturnType<ReturnType<typeof ticketViews>['view']>;

export async function projectTicket(env: Env, credential: Reader, row: any): Promise<TicketView> {
  recordBoundary(credential, row);
  return ticketViews(credential, await env.DB.batch(ticketStatements(env.DB, credential, JSON.stringify([row.id])))).view(row);
}

function safeChange(change: Change, fields: ClassifiedDropdown[], groupIds: Set<string>): SafeChange | null {
  if (change.custom) {
    const field = fields.find(field => field.name === change.field || field.id === change.field);
    if (!field) return null;
    const before = dropdownValue(field, change.before), after = dropdownValue(field, change.after);
    return before !== undefined && after !== undefined
      ? { field: 'custom_field', field_id: field.id, before, after } : null;
  }
  const options: Record<string, readonly string[]> = {
    state: ['open', 'paused', 'closed', 'cancelled'], type: ticketTypes, kind: ['request', ...ticketTypes],
    priority: ['P1', 'P2', 'P3', 'P4'], impact: [...levels, 'individual'], urgency: levels,
    category: Object.keys(categories), subcategory: [...new Set(Object.values(categories).flat())],
  };
  const groupField = ['group', 'groupId', 'group_id'].includes(change.field);
  const allowed = Object.hasOwn(options, change.field) ? options[change.field] : groupField ? [...groupIds] : null;
  if (!allowed) return null;
  const valid = (value: unknown) => value === null || (typeof value === 'string' && allowed.includes(value));
  if (!valid(change.before) || !valid(change.after)) return null;
  // Historical group labels are not reconstructed from mutable configuration.
  return { field: groupField ? 'group' : change.field, before: scalar(change.before), after: scalar(change.after) };
}

const auditColumns = `e.id,e.target,e.action,e.detail_json,e.created_at,CASE WHEN ${erasedPerson('e.actor_id', '?1')}
  THEN 'Erased person' WHEN EXISTS(SELECT 1 FROM users u WHERE u.id=e.actor_id) THEN e.actor_id ELSE NULL END actor`;
const listedActions = actions.map(action => `'${action}'`).join(',');
const groupStatement = (db: D1Database, workspaceId: string) => db.prepare('SELECT id FROM work_groups WHERE workspace_id=?').bind(workspaceId);

function historyView(credential: Reader, row: any, thread: Message[], events: Audit[], projections: HistoryProjection[], fields: ClassifiedDropdown[], groupIds: Set<string>) {
  const permittedFields = fieldsFor(fields, row.kind);
  const changes = events.map((event, index) => {
    const projection = projections[index], cleared = projection.redacted === 'erasure';
    return { id: event.id, at: event.created_at, kind: 'change' as const, actor: projection.actor?.id==='[erased]'||isArchiveAlias(projection.actor?.id)?'Erased person':event.actor,
      actorKind: event.action === 'work.scenario_run' ? 'scenario' : event.action === 'work.routed' ? 'rule'
        : event.action === 'work.classification_proposed' ? 'agent' : 'person',
      action: event.action, visibility: 'private',
      changes: projection.changes.map(change => safeChange({...change,field:change.fieldId??change.field,custom:!!change.fieldId || ('custom' in change && !!change.custom)}, permittedFields, groupIds))
        .filter((change): change is SafeChange => change !== null),
      ...(cleared ? { redacted: 'erasure' as const,redactedAt:projection.redactedAt } : {}),
    };
  });
  const messageEntries = thread.map(message => ({ id: message.id, at: message.created_at, kind: 'message' as const,
    actor: message.author_id ?? 'Erased person', actorKind: message.author_id === credential.principal_id ? 'automation' : 'person', action: 'Message',
    visibility: message.visibility, body: message.body, changes: [] as SafeChange[] }));
  return { items: [...changes, ...messageEntries].sort((a, b) => a.at.localeCompare(b.at)) };
}
export type HistoryView = ReturnType<typeof historyView>;

export async function projectHistory(env: Env, credential: Reader, row: any): Promise<HistoryView> {
  recordBoundary(credential, row);
  const db = env.DB, ws = credential.workspace_id;
  const [stored, groups, ...ticket] = await db.batch<any>([
    db.prepare(`SELECT ${auditColumns} FROM audit_events e WHERE e.workspace_id=?1 AND e.target=?2
      AND e.action IN (${listedActions}) ORDER BY e.created_at,e.rowid`).bind(ws, row.id),
    groupStatement(db, ws), ...ticketStatements(db, credential, JSON.stringify([row.id])),
  ]);
  const { thread, fields } = ticketViews(credential, ticket), events: Audit[] = stored.results;
  const projections = await Promise.all(events.map(event =>
    readHistoryEvent({ env, principal: { workspaceId: ws } }, event.action, JSON.parse(event.detail_json), event.actor ?? undefined, event.id)));
  return historyView(credential, row, thread(row), events, projections, fields, new Set(groups.results.map(group => group.id)));
}

/** Where each ticket's history sits, and its size. The audit log has no index by
 * ticket, so a search scans it once here and then reads those rows directly. */
export function historyIndexStatement(db: D1Database, workspaceId: string) {
  return db.prepare(`SELECT target work_id,json_group_array(rowid) events,SUM(length(detail_json)) size FROM audit_events
    WHERE workspace_id=? AND action IN (${listedActions}) GROUP BY target`).bind(workspaceId);
}
export function historyStatements(db: D1Database, reader: Reader, events: number[]) {
  const ws = reader.workspace_id;
  return [db.prepare(`SELECT ${auditColumns} FROM audit_events e WHERE ${inList('e.rowid', '?2')} AND e.workspace_id=?1
    ORDER BY e.created_at,e.rowid`).bind(ws, JSON.stringify(events)), groupStatement(db, ws), ...historyPolicyStatements(db, ws)];
}
export async function historyViews(env: Env, reader: Reader, results: D1Result<any>[], views: ReturnType<typeof ticketViews>) {
  const [stored, groups, ...policy] = results, events: Audit[] = stored.results;
  const projections = await readAuditHistory({ env, principal: { workspaceId: reader.workspace_id } }, policy, events);
  const groupIds = new Set<string>(groups.results.map(group => group.id));
  const eventsOf = byWork(events.map((event, index) => ({ work_id: event.target, event, projection: projections[index] })));
  return (row: any) => {
    const own = eventsOf.get(row.id) ?? [];
    return historyView(reader, row, views.thread(row), own.map(o => o.event), own.map(o => o.projection), views.fields, groupIds);
  };
}

/** Match each visible value independently so keys and JSON syntax cannot produce hits. */
export function ticketSearchMatcher(query: string) {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
  const term = normalize(query);
  function matches(value: unknown): boolean {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      return normalize(String(value)).includes(term);
    return value !== null && typeof value === 'object' && Object.values(value).some(matches);
  }
  return (ticket: TicketView, history: HistoryView) =>
    matches(ticket) || matches(history);
}
