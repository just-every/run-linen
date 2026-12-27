import { useEffect, useRef, useState } from "react";
import { useRemote } from "./state";
import { useGroups } from "./work-groups";
import { SaveView, useViews, type SavedView } from "./work-views";
import { BulkUpdate } from "./work-bulk";
import { TriageShortcuts } from "./work-triage";
import { useSession } from "./state";
import { Icon } from "./icons";
import { Badge, Empty, ErrorNotice, Loading } from "./primitives";
import { usePeopleLabels } from "./people-labels";
import { isOpen, useQueue } from "./queue";
import type { WorkRecord } from "./work";
import { QueueEscalation } from "./work-sla";
import { slaTime } from "../features/work/sla-time";
import { progressException, requestFacts, requestFor, requestStatus } from "./request-facts";
import { DepartmentSelect, useDepartments } from "./departments";
import { humanize } from "./api";

/** A short, stable reference for a request: the start of its real id. */
export const shortRef = (id: string) => id.replace(/-/g, "").slice(0, 6).toUpperCase();
/** "9:14 AM" today, "Oct 17" earlier this year, as the queue's time column reads. */
export function queueTime(value: string) {
  const at = new Date(value), now = new Date();
  if (Number.isNaN(at.getTime())) return value;
  const sameDay = at.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat("en-US", sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(at);
}

type Filter = [key: string, label: string, test: (item: WorkRecord) => boolean];

const allRequests = { departmentId: "", source: "", filter: "all" };
const viewOrder: Record<string, string> = {
  updated: "Recently updated", oldest: "Oldest first", created: "Newest first", priority: "Priority (P1 first)",
};

/** Carry the queue controls through search and back to a request. Each
 * history entry keeps its own selection, never rows, counts or deadlines. */
export function useQueueSelection(remember = true) {
  const [selection, setSelection] = useState<typeof allRequests>(() =>
    remember && typeof window !== "undefined" ? history.state?.linenQueue ?? allRequests : allRequests);
  useEffect(() => {
    if (!remember) return;
    const inDesk = () => !location.hash || /^#\/(work|search)([/?]|$)/.test(location.hash);
    const store = () => history.replaceState({ ...history.state, linenQueue: selection }, "");
    function navigate() {
      if (!inDesk()) return;
      if (history.state?.linenQueue) setSelection(history.state.linenQueue);
      else store();
    }
    if (inDesk()) store();
    // popstate precedes the hashchange that switches between these screens.
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, [remember, selection]);
  return [selection, setSelection] as const;
}

function viewSummary({ filters, sort }: SavedView, group?: string) {
  return [
    filters.groupId && (group || "Selected group"),
    filters.state === "open" ? "Open including paused" : filters.state === "closed" && "Closed or cancelled",
    filters.assignee === "me" ? "Assigned to me" : filters.assignee === "none" && "Unassigned",
    filters.priority, filters.kind && humanize(filters.kind), viewOrder[sort],
  ].filter(Boolean).join(" · ");
}

/** The queue of the Requests workbench: counted filter chips over a dense table of conversations, the open one highlighted. */
export function Queue({ selectedId }: { selectedId?: string }) {
  const queue = useQueue(),
    personName = usePeopleLabels(),
    { session } = useSession(),
    operator = session.principal.roles.some((r) => ["owner", "operator", "hr"].includes(r)),
    [selection, setSelection] = useQueueSelection(operator),
    { departmentId, source, filter } = selection,
    groups = useGroups(), departments = useDepartments();
  const setSource = (source: string) => setSelection(current => ({ ...current, source }));
  const me = session.user.id;
  // DESK-001: a lead reads their group's view (its non-restricted tickets) in place of the whole queue.
  const leadOf = (groups.data?.items ?? []).filter((g) => g.members.some((m) => m.userId === me && m.lead)),
    views = useViews(operator),
    lead = useRemote<{ items: WorkRecord[] }>(source ? (source.startsWith("lead:") ? `/work-groups/${encodeURIComponent(source.slice(5))}/queue` : `/work-views/${encodeURIComponent(source.slice(5))}/work`) : null, 30000),
    departmentQueue=useRemote<{items:WorkRecord[]}>(departmentId?`/work?departmentId=${encodeURIComponent(departmentId)}`:null,departmentId?30000:0),
    remote = source ? lead : departmentId?departmentQueue:queue;
  // A change in the open conversation refreshes the main queue. Refresh its
  // selected view too, including when the ticket just left this group.
  const wasLoading = useRef(queue.loading);
  useEffect(() => {
    if (queue.loading && !wasLoading.current && remote.refresh !== queue.refresh) remote.refresh();
    wasLoading.current = queue.loading;
  }, [queue.loading, queue.refresh, remote.refresh]);
  const filters: Filter[] = operator
    ? [
        ["all", "All", () => true],
        ["mine", "Mine", (item) => item.assignee_id === me && isOpen(item)],
        ["unassigned", "Unassigned", (item) => !item.assignee_id && isOpen(item)],
        // The responsibilities waiting on this person, and every request with an exception: counted and
        // filtered here, so the queue itself stays on the first screen.
        ["you", "Needs you", (item) => Boolean(item.attention?.length)],
        ["attention", "Needs attention", (item) => Boolean(progressException(item.progress))],
      ]
    : [
        ["all", "All", () => true],
        ["open", "Open", isOpen],
        ["closed", "Closed", (item) => !isOpen(item)],
      ];
  const leads = leadOf.filter(g => !departmentId || g.departmentId === departmentId);
  const options = (views.data?.items ?? []).filter(v => !departmentId || v.departmentId === departmentId);
  const saved = options.find(view => `view:${view.id}` === source);
  const missing = source && !saved && !leads.some(group => `lead:${group.id}` === source);
  const workspaceName = (id?: string | null) => departments.data?.items.find(d => d.id === id)?.name;
  const scopeLabel = (id?: string | null) => id ? ` · ${workspaceName(id) || "Service workspace"}` : "";
  // Only rows actually on screen participate in counts and keyboard navigation.
  const ready = !!remote.data && !remote.loading && !remote.error && !remote.backgroundError,
    items = ready ? (remote.data?.items ?? []).filter(item => !departmentId || item.department_id === departmentId) : [],
    active = filters.find(([key]) => key === filter) ?? filters[0],
    shown = items.filter(active[2]);
  return (
    <section className="queue" aria-label="Request queue">
      {operator && (
        <div className="queue-view">
          <div className="queue-scope">
            <DepartmentSelect items={(departments.data?.items??[]).filter(d=>d.canStaff)} value={departmentId} onChange={value => setSelection({ ...selection, departmentId: value, source: "" })} label="Queue workspace" empty="All workspaces"/>
            <ErrorNotice error={departments.error} retry={departments.refresh}/>
            <label>
              Queue view
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">{departmentId ? "All in this workspace" : "All requests I can read"}</option>
                {missing && <option value={source} disabled>{views.loading || groups.loading ? "Loading view…" : "View unavailable"}</option>}
                {leads.map(g => <option key={g.id} value={`lead:${g.id}`}>Lead view · {g.name}{scopeLabel(g.departmentId)}</option>)}
                {options.map(v => <option key={v.id} value={`view:${v.id}`}>{v.name}{scopeLabel(v.departmentId)}{v.shared ? " · shared" : ""}</option>)}
              </select>
            </label>
          </div>
          <ErrorNotice error={views.error} retry={views.refresh} />
          {saved && <p className="queue-scope detail-prose">
            {viewSummary(saved, groups.data?.items.find(g => g.id === saved.filters.groupId)?.name)}
          </p>}
          {(!departmentId||session.principal.roles.includes('owner'))&&<SaveView groups={(groups.data?.items ?? []).filter(g=>(g.departmentId??'')===departmentId)} departmentId={departmentId} onSaved={(v) => { views.refresh(); setSource(`view:${v.id}`); }} />}
          <BulkUpdate items={shown} onDone={queue.refresh} />
          <TriageShortcuts ids={shown.map((item) => item.id)} selectedId={selectedId} />
        </div>
      )}
      <div className="chips" role="group" aria-label="Show requests">
        {filters.map(([key, label, test]) => (
          <button
            key={key}
            type="button"
            className={`chip-filter ${key === "attention" ? "danger" : ""}`}
            aria-pressed={active[0] === key}
            onClick={() => setSelection({ ...selection, filter: key })}
          >
            {label}
            {ready && <span className="chip-count">{items.filter(test).length}</span>}
          </button>
        ))}
        <button className="chip-refresh" type="button" onClick={remote.refresh} aria-label="Refresh conversations" data-tip="Refresh conversations">
          <Icon name="refresh" size={18} />
        </button>
      </div>
      {ready && selectedId && (source || departmentId || filter !== "all") && !shown.some(item => item.id === selectedId) &&
        <p className="meta-sub">The open request is outside this view.</p>}
      {remote.loading ? (
        <Loading />
      ) : remote.error || remote.backgroundError ? (
        <ErrorNotice error={remote.error ?? remote.backgroundError} retry={remote.refresh} />
      ) : shown.length ? (
        <QueueTable shown={shown} selectedId={selectedId} personName={personName} />
      ) : items.length ? (
        <Empty title="Nothing in this view.">No conversation matches {active[1].toLowerCase()}. Choose another view above.</Empty>
      ) : source || departmentId ? (
        <Empty title="No requests in this view.">Refresh conversations or choose a different queue view or workspace.</Empty>
      ) : (
        <Empty title="A fresh start.">Your first request will appear here. Nothing is running or verified yet.</Empty>
      )}
    </section>
  );
}

/** The same rows appear in the full queue, a saved view and a lead's view. */
export function QueueTable({ shown, selectedId, personName }: {
  shown: WorkRecord[];
  selectedId?: string;
  personName: (id: unknown) => string;
}) {
  return (
    <div className="queue-table" role="table" aria-label="Your conversations">
      <div className="queue-row queue-header" role="row">
        <span role="columnheader" className="q-kind"><span className="visually-hidden">Kind</span></span>
        <span role="columnheader">ID</span>
        <span role="columnheader">For</span>
        <span role="columnheader">Subject</span>
        <span role="columnheader">Updated</span>
        <span role="columnheader">Status</span>
      </div>
      {shown.map((item) => {
        const attention = Boolean(progressException(item.progress)),
          { team, place } = requestFacts(item);
        return (
          <a
            className={`queue-row ${item.id === selectedId ? "selected" : ""}`}
            href={`#/work/${item.id}`}
            key={item.id}
            role="row"
            aria-current={item.id === selectedId ? "true" : undefined}
          >
            <span role="cell" className={`q-kind kind-${item.kind}`}>
              <Icon name={item.kind === "incident" ? "alert" : "file"} size={20} />
            </span>
            <span role="cell" className="q-ref">{shortRef(item.id)}</span>
            <span role="cell" className="q-person">
              <strong>{requestFor(item, personName)}</strong>
              <small>{[item.department_name,team, place, item.group_name, item.priority].filter(Boolean).join(" · ") || (item.kind === "incident" ? "Incident" : "Request")}</small>
              {(item.group_name || item.nextEscalation || item.nextResponse) && <small>{item.assignee_id ? `Owner · ${personName(item.assignee_id)}` : "Unassigned"}</small>}
            </span>
            <span role="cell" className="q-subject">
              <strong title={item.title}>{item.title}</strong>
              {item.nextResponse && <small className={item.nextResponse.breached ? "late" : undefined}>
                Next response {item.nextResponse.breached ? "overdue since" : "due"}{" "}
                <time dateTime={item.nextResponse.dueAt}>{slaTime(item.nextResponse.dueAt, item.nextResponse.timezone)}</time>
              </small>}
              {item.nextEscalation && <QueueEscalation step={item.nextEscalation} />}
            </span>
            <span role="cell" className={`q-time ${attention ? "late" : ""}`}>
              <Icon name="clock" size={15} />
              <time dateTime={item.updated_at ?? item.created_at}>{queueTime(item.updated_at ?? item.created_at)}</time>
            </span>
            <span role="cell" className="q-status">
              <Badge value={requestStatus(item)} />
            </span>
            <Icon name="chevron-right" size={18} className="q-go" />
          </a>
        );
      })}
    </div>
  );
}
