import { date, humanize, text, type RecordValue } from "./api";
import type { DomainRecord } from "./decisions";
import { ActionForm, type Field } from "./forms";
import { Badge, ErrorNotice, Facts, Loading } from "./primitives";
import { useRemote } from "./state";

const second = 1000;
const day = 86_400 * second;

export function watchingCheckFields(
  monitors: DomainRecord[], services: string[], selected: string[] = [], windowMs = day,
): Field[] {
  const options = monitors
    .filter(monitor => services.includes(monitor.data.serviceId))
    .map(monitor => ({ value: monitor.id, label: text(monitor.data.name), checked: selected.includes(monitor.id) }));
  for (const id of selected) {
    if (!options.some(option => option.value === id)) {
      options.push({ value: id, label: `Unavailable check (${id})`, checked: true });
    }
  }
  return [
    {
      name: "monitorIds", label: "Watching checks", type: "checkboxes", options,
      hint: options.length ? "Select checks for each affected service." : "No watching checks are configured for the selected service.",
    },
    {
      name: "observationWindowSeconds", label: "Observation window (seconds)", type: "number",
      value: windowMs / second, required: true, hint: "24 hours is 86,400 seconds.",
    },
  ];
}

export function watchingCheckInput(values: RecordValue) {
  const { observationWindowSeconds, monitorIds, ...rest } = values;
  return { ...rest, monitorIds: monitorIds ?? [], observationWindowMs: Math.round(Number(observationWindowSeconds) * second) };
}

interface MonitorEvent {
  id: string;
  monitorId?: string;
  status: string;
  observedAt: string;
  source: string;
}

const eventLabels: Record<string, string> = { healthy: "recovery", failed: "failure", degraded: "degradation" };

interface IncidentSource {
  id: string;
  revision?: number;
  monitorEvents?: MonitorEvent[];
}

interface Review {
  summary: string;
  outcome: string;
  closedAt: string;
  incidentIds: string[];
  incidentSources?: IncidentSource[];
  backoutOutcome: string;
  backouts?: { invocationId: string; state: string; evidenceIds: string[] }[];
  healthEvidence?: {
    checkedAt: string;
    windowMs: number;
    checks: { id: string; revision: number; eventIds: string[]; from: string; through: string }[];
  };
}

function ReviewIncident({ source }: { source: IncidentSource }) {
  const incident = useRemote<DomainRecord>(`/incidents/${source.id}`);
  return <li>
    {incident.loading ? <Loading label="Reading linked incident…" /> : incident.data ? <>
      <a href={`#/incidents/${source.id}`}>{text(incident.data.data.title)}</a>
      {source.revision !== undefined && <span> · revision {source.revision}</span>}
      {!!source.monitorEvents?.length && <ul>{source.monitorEvents.map(event => <li key={`${event.monitorId ?? ''}:${event.id}`}>
        {event.source === "uptime" ? "Uptime" : humanize(event.source)} {eventLabels[event.status] ?? humanize(event.status)} · {date(event.observedAt)} · <code>{event.id}</code>
      </li>)}</ul>}
    </> : <span>Linked incident unavailable</span>}
  </li>;
}

function ClosedReview({ review, monitorName }: { review: Review; monitorName: (id: string) => string }) {
  const health = review.healthEvidence;
  const incidents = review.incidentSources ?? review.incidentIds.map(id => ({ id }));
  return <>
    <p><Badge value="closed" /></p>
    <p>{review.summary}</p>
    <Facts entries={[["Change outcome", humanize(review.outcome)], ["Review closed", date(review.closedAt)]]} />
    {health && <details className="evidence">
      <summary>Health evidence</summary>
      <Facts entries={[["Observation window", `${health.windowMs / second} seconds`], ["Checked", date(health.checkedAt)]]} />
      {health.checks.map(check => <section key={check.id}>
        <h4>{monitorName(check.id)}</h4>
        <p>Healthy from {date(check.from)} through {date(check.through)} · check revision {check.revision}</p>
        <p>Signed healthy events</p>
        <ul>{check.eventIds.map(id => <li key={id}><code>{id}</code></li>)}</ul>
      </section>)}
    </details>}
    <h3>Linked incidents</h3>
    {incidents.length ? <ul>{incidents.map(source => <ReviewIncident key={source.id} source={source} />)}</ul> : <p>No linked incidents were recorded.</p>}
    <h3>Backout outcome</h3>
    {review.backoutOutcome === "not-attempted" ? <p>No backout was attempted.</p> : <ul>{review.backouts?.map(backout => <li key={backout.invocationId}>
      {backout.state === "verified" ? "Verified rollback" : humanize(backout.state)} · invocation <code>{backout.invocationId}</code>
      {!!backout.evidenceIds.length && <ul>{backout.evidenceIds.map(id => <li key={id}><code>{id}</code></li>)}</ul>}
    </li>)}</ul>}
  </>;
}

export function ChangeReview({ record, canEdit, refresh }: { record: DomainRecord; canEdit: boolean; refresh: () => void }) {
  const d = record.data, ids: string[] = d.monitorIds ?? [], base = `/changes/${record.id}`;
  const review: Review | undefined = d.postImplementationReview;
  const editable = canEdit && d.reviewState !== "closed" && !d.implementationStartedAt;
  const monitors = useRemote<{ items: DomainRecord[] }>(editable || ids.length ? "/monitors" : null);
  const monitorName = (id: string) => text(monitors.data?.items.find(monitor => monitor.id === id)?.data.name, id);
  return <section aria-label="Post-implementation review">
    <h2>Post-implementation review</h2>
    {review ? <ClosedReview review={review} monitorName={monitorName} /> : d.reviewState === "closed"
      ? <p>Review closed. Evidence is unavailable to your account.</p> : <>
      <Facts entries={[
        ["Watching checks", ids.map(monitorName).join(", ") || "None selected"],
        ["Observation window", `${(d.observationWindowMs ?? day) / second} seconds`],
      ]} />
      {editable && (monitors.data ? <ActionForm
        key={record.revision}
        title="Edit watching checks" path={base} method="PATCH" defaults={{ revision: record.revision }}
        fields={watchingCheckFields(monitors.data.items, d.services, ids, d.observationWindowMs)}
        transform={watchingCheckInput} submit="Save watching checks" onSaved={refresh}
        explanation={d.changeType === "standard"
          ? "Changing the monitoring plan returns this change to normal approval."
          : "Changing the monitoring plan requires a fresh implementation decision."}
      /> : monitors.error ? <ErrorNotice error={monitors.error} retry={monitors.refresh} /> : <Loading label="Reading watching checks…" />)}
      {canEdit && ids.length > 0 && ["verified", "compensated"].includes(d.state) && <ActionForm
        title="Close review" path={`${base}/review`} defaults={{ revision: record.revision }}
        fields={[{ name: "summary", label: "Review summary", type: "textarea", required: true }]}
        explanation="Closure records the signed health evidence, linked incidents and backout outcome. The checks must stay healthy for the full observation window."
        submit="Close post-implementation review" onSaved={refresh}
      />}
    </>}
  </section>;
}
