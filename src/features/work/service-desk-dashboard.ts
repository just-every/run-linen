import { ApiError, now } from '../../platform/http';
import type { WorkContext } from './core';
import { departmentReportScope } from './department-report-scope';
import { departmentNotHrSql } from './department-spaces';
import { reportReader } from './report-data';
import { targetState, type SlaPause } from './sla-clock';
import type { BusinessCalendar } from './calendar';

function localDates(from: string, until: string, timezone: string) {
  let formatter: Intl.DateTimeFormat;
  try {
    if (!/^[A-Za-z_][A-Za-z0-9_+/-]*$/.test(timezone)) throw new Error();
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    throw new ApiError(400, 'timezone', 'Choose an IANA time zone.');
  }
  function boundary(day: string) {
    const utc = Date.parse(day + 'T00:00:00.000Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== day)
      throw new ApiError(400, 'date', 'Choose valid calendar dates.');
    const localDay = (instant: number) => {
      const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
      return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
    };
    // Find the first instant of this local day, including days whose clocks skip midnight.
    let before = utc - 86400000, after = utc + 86400000;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (localDay(middle) < day) before = middle;
      else after = middle;
    }
    return new Date(after).toISOString();
  }
  const start = boundary(from), end = boundary(until);
  if (start >= end) throw new ApiError(400, 'range', 'Until must be after From.');
  return { from, until, timezone, start, end };
}

interface DashboardRow {
  id: string; title: string; createdAt: string; responseAt: string | null;
  groupId: string | null; groupName: string | null; assigneeId: string | null; assigneeName: string | null;
  state: string; closedAt: string | null; opened: 0 | 1;
  clock: string | null; pauses: string;
}

async function dashboardRows(ctx: WorkContext, start: string, asOf: string) {
  const scope = departmentReportScope(ctx);
  // The first state or policy change at or after the cutoff records what was in effect before it.
  // Older transition events used before/after objects without field-level changes.
  const result = await ctx.env.DB.prepare(`
    WITH scoped AS (
      SELECT w.* FROM work_records w
      WHERE w.workspace_id=? AND julianday(w.created_at)<julianday(?)
        AND w.sensitivity='normal' AND ${departmentNotHrSql('w')} AND ${scope.sql}
        AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=w.workspace_id AND e.person_id IN(w.requester_id,w.beneficiary_id))
    ), later_events AS (
      SELECT a.target work_id, a.detail_json, a.action,
        ROW_NUMBER() OVER (
          PARTITION BY a.target, a.action='work.sla_bound' ORDER BY a.created_at,a.rowid
        ) position
      FROM audit_events a JOIN scoped w ON w.workspace_id=a.workspace_id AND w.id=a.target
      WHERE a.workspace_id=? AND a.created_at>=? AND (
        (a.action='work.sla_bound' AND julianday(w.created_at)>=julianday(?)) OR
        (a.action IN ('work.transitioned','work.merged') AND (
          json_extract(a.detail_json,'$.before.state') IS NOT NULL OR
          EXISTS(SELECT 1 FROM json_each(a.detail_json,'$.changes') change WHERE json_extract(change.value,'$.field')='state')
        ))
      )
    ), snapshot AS (
      SELECT w.*,
        COALESCE(
          (SELECT json_extract(value,'$.before') FROM json_each(t.detail_json,'$.changes') WHERE json_extract(value,'$.field')='state'),
          json_extract(t.detail_json,'$.before.state'),
          CASE WHEN w.state='closed' AND julianday(w.closed_at)>=julianday(?) THEN 'open' ELSE w.state END
        ) state_at,
        COALESCE(
          (SELECT json_extract(value,'$.before') FROM json_each(t.detail_json,'$.changes') WHERE json_extract(value,'$.field') IN ('closedAt','closed at')),
          w.closed_at
        ) closed_at_snapshot,
        julianday(w.created_at)>=julianday(?) opened
      FROM scoped w LEFT JOIN later_events t ON t.work_id=w.id AND t.position=1 AND t.action<>'work.sla_bound'
    )
    SELECT w.id,w.title,w.created_at createdAt,w.response_at responseAt,w.group_id groupId,g.name groupName,
      w.assignee_id assigneeId,u.name assigneeName,w.state_at state,w.closed_at_snapshot closedAt,w.opened,
      COALESCE(
        (SELECT json_extract(value,'$.before') FROM json_each(b.detail_json,'$.changes')
         WHERE json_extract(value,'$.field')='resolutionClock' AND json_extract(value,'$.before.boundAt')<?),
        CASE WHEN c.work_id IS NOT NULL THEN json_object(
          'resolutionMinutes',json_extract(c.policy_json,'$.resolutionMinutes'),
          'pauseOn',json_extract(c.policy_json,'$.pauseOn'),'calendar',json(c.calendar_json)
        ) END
      ) clock,
      CASE WHEN c.work_id IS NOT NULL OR b.work_id IS NOT NULL THEN (
        SELECT json_group_array(json_object('waiting_on',p.waiting_on,'paused_at',p.paused_at,
          'resumed_at',CASE WHEN p.resumed_at<? THEN p.resumed_at END))
        FROM work_sla_pauses p WHERE p.workspace_id=w.workspace_id AND p.work_id=w.id AND p.paused_at<?
      ) ELSE '[]' END pauses
    FROM snapshot w
    LEFT JOIN work_groups g ON g.workspace_id=w.workspace_id AND g.id=w.group_id
    LEFT JOIN memberships m ON m.workspace_id=w.workspace_id AND m.user_id=w.assignee_id
    LEFT JOIN users u ON u.id=m.user_id
    LEFT JOIN later_events b ON b.work_id=w.id AND b.position=1 AND b.action='work.sla_bound'
    LEFT JOIN work_sla_clocks c ON w.opened AND c.workspace_id=w.workspace_id AND c.work_id=w.id AND c.bound_at<?
    WHERE w.opened OR w.state_at NOT IN ('closed','cancelled')
    ORDER BY w.created_at,w.id LIMIT 10001
  `).bind(ctx.principal.workspaceId, asOf, ...scope.bindings, ctx.principal.workspaceId, asOf, start, asOf, start, asOf, asOf, asOf, asOf).all<DashboardRow>();
  if (result.results.length > 10000)
    throw new ApiError(422, 'report_size', 'The selected period and backlog exceed 10,000 tickets.');
  return result.results;
}

function ticket(row: DashboardRow, asOf: string) {
  const cutoff = Date.parse(asOf), created = Date.parse(row.createdAt);
  const response = Date.parse(row.responseAt ?? '');
  let sla: ReturnType<typeof targetState>['state'] | null = null;
  if (row.clock && row.state !== 'cancelled') {
    const clock: { resolutionMinutes: number; pauseOn: string[]; calendar: BusinessCalendar | null } = JSON.parse(row.clock);
    const pauses: SlaPause[] = JSON.parse(row.pauses);
    const closed = Date.parse(row.closedAt ?? '');
    const metAt = row.state === 'closed' && closed >= created && closed < cutoff ? new Date(closed).toISOString() : null;
    if (row.state !== 'closed' || metAt) {
      sla = targetState('resolution', new Date(created).toISOString(), clock.resolutionMinutes, metAt, clock.calendar,
        pauses.filter(pause => pause.waiting_on && clock.pauseOn.includes(pause.waiting_on)), asOf).state;
    }
  }
  return {
    id: row.id, title: row.title, createdAt: row.createdAt, groupId: row.groupId, assigneeId: row.assigneeId,
    opened: Boolean(row.opened), backlog: row.state !== 'closed' && row.state !== 'cancelled', state: row.state,
    responseMs: row.opened && response >= created && response < cutoff ? response - created : null, sla,
  };
}

type DashboardTicket = ReturnType<typeof ticket>;
export const dashboardDefinitions = {
  volume: { label: 'Ticket volume', definition: 'Tickets opened during the selected dates.' },
  backlog: { label: 'Backlog', definition: 'Tickets still open at the cutoff, including tickets opened before the period. Closed and cancelled tickets are excluded.' },
  response: { label: 'First-response time', definition: 'Mean elapsed time from opening to the first recorded staff response for tickets opened during the period and answered before the cutoff.' },
  sla: { label: 'Resolution SLA attainment', definition: 'Resolution targets met divided by targets met or breached by the cutoff, for tickets opened during the period. Uses the policy and pauses in effect before the cutoff, where recorded.' },
};

function metrics(tickets: DashboardTicket[]) {
  let opened = 0, backlog = 0, responses = 0, elapsed = 0, met = 0, breached = 0;
  for (const item of tickets) {
    if (item.opened) opened++;
    if (item.backlog) backlog++;
    if (item.responseMs !== null) {
      responses++;
      elapsed += item.responseMs;
    }
    if (item.sla === 'met') met++;
    if (item.sla === 'breached') breached++;
  }
  return {
    volume: { value: opened, denominator: opened, missing: 0 },
    backlog: { value: backlog, denominator: backlog, missing: 0 },
    response: { value: responses ? elapsed / responses : null, denominator: responses, missing: opened - responses },
    sla: { value: met + breached ? 100 * met / (met + breached) : null, numerator: met, denominator: met + breached, missing: opened - met - breached },
  };
}

export async function serviceDeskDashboard(ctx: WorkContext, from: string, until: string, timezone: string) {
  await reportReader(ctx);
  const dates = localDates(from, until, timezone);
  const observedAt = now(), asOf = dates.end < observedAt ? dates.end : observedAt;
  if (dates.start >= asOf) throw new ApiError(400, 'range', 'From must be before the reporting cutoff.');
  const rows = await dashboardRows(ctx, dates.start, asOf);
  const tickets = rows.map(row => ticket(row, asOf));
  function breakdown(dimension: 'team' | 'agent') {
    const groups = new Map<string | null, { name: string; tickets: DashboardTicket[] }>();
    rows.forEach((row, index) => {
      const [key, name] = dimension === 'team'
        ? [row.groupId, row.groupName ?? (row.groupId ? 'Former team' : 'No team')]
        : [row.assigneeId, row.assigneeName ?? (row.assigneeId ? 'Former agent' : 'Unassigned')];
      if (!groups.has(key)) groups.set(key, { name, tickets: [] });
      groups.get(key)!.tickets.push(tickets[index]);
    });
    return [...groups].map(([id, group]) => ({ id, name: group.name, metrics: metrics(group.tickets) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return {
    range: { ...dates, asOf }, definitions: dashboardDefinitions, totals: metrics(tickets),
    teams: breakdown('team'), agents: breakdown('agent'), tickets,
  };
}

export type ServiceDeskDashboardData = Awaited<ReturnType<typeof serviceDeskDashboard>>;
