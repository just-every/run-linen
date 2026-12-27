import { humanize } from "./api";
import { useRemote } from "./state";
import { Badge, ErrorNotice } from "./primitives";
import { slaTime } from "../features/work/sla-time";
import type { QueueTimes } from "../features/work/sla-policies";

interface SlaTarget { target: string; startedAt: string; dueAt: string | null; metAt: string | null; state: string; breachedAt: string | null }
export interface WorkSlaData {
  policy: null | { name: string; hours: string; calendar: null | { timezone: string; location?: string | null; holidayCatalog?: string | null }; pauseOn: string[] };
  firstResponse?: SlaTarget; nextResponses?: SlaTarget[]; resolution?: SlaTarget;
  pauses?: { waiting_on: string | null; paused_at: string; resumed_at: string | null; stopsClock: boolean }[];
}
export function QueueEscalation({ step }: { step: NonNullable<QueueTimes["nextEscalation"]> }) {
  return <small>
    {step.waitingOn && <>Waiting on {step.waitingOn} · </>}
    Level {step.level} escalation · {humanize(step.target)} · {step.dueAt
      ? <>Due <time dateTime={step.dueAt}>{slaTime(step.dueAt, step.timezone)}</time></>
      : step.waitingOn ? "Clock paused" : "Awaiting next due check"}
    {step.recordedDueAt && <> · Previously due {slaTime(step.recordedDueAt, step.timezone)}</>}
  </small>;
}

export function SlaTargetRow({ value, zone }: { value: SlaTarget; zone: string }) {
  return <tr>
    <th scope="row">{humanize(value.target)}</th>
    <td><Badge value={value.state} /></td>
    <td data-label="Due">{slaTime(value.dueAt, zone)}</td>
    <td data-label="Met">{value.metAt ? slaTime(value.metAt, zone) : "Not yet"}</td>
    <td>{value.breachedAt ? `Breached ${slaTime(value.breachedAt, zone)}` : "No breach"}</td>
  </tr>;
}

/** DESK-004: the ticket's bound policy and each target's due, met and breach times. */
export function WorkSla({ workId }: { workId: string }) {
  const remote = useRemote<WorkSlaData>(`/work/${encodeURIComponent(workId)}/sla`, 30000), data = remote.data;
  if (remote.error || remote.backgroundError) return <ErrorNotice error={remote.error ?? remote.backgroundError} retry={remote.refresh} />;
  if (!data) return null;
  if (!data.policy) return <section className="work-controls" aria-label="SLA targets">
    <h3>Service level</h3><p>No SLA policy matches this ticket's classification.</p>
    <WorkFollowups workId={workId} zone="UTC" sla={data} />
  </section>;
  const zone = data.policy.calendar?.timezone ?? "UTC", next = data.nextResponses?.at(-1);
  const pause = data.pauses?.find(p => !p.resumed_at);
  return <section className="work-controls" aria-label="SLA targets">
    <h3>Service level · {data.policy.name}</h3>
    {pause && <p><strong>{pause.waiting_on ? `Waiting on the ${pause.waiting_on}` : "Internal hold"}</strong> since {slaTime(pause.paused_at, zone)}.
      {" "}{pause.stopsClock ? "Resume in Service controls when work can continue. Changing the owner keeps the wait in place." : "The service clock keeps running."}</p>}
    <p>{data.policy.hours === "business"
      ? `Business hours in ${data.policy.calendar?.location ?? zone} (${zone})${data.policy.calendar?.holidayCatalog === "us-federal" ? ", US federal holidays observed" : ""}.`
      : "Calendar hours: every minute counts."} Clock pauses while awaiting {data.policy.pauseOn.length ? data.policy.pauseOn.join(" or ") : "nobody"}.</p>
    <div className="ticket-times"><table>
      <thead><tr><th scope="col">Target</th><th scope="col">State</th><th scope="col">Due</th><th scope="col">Met</th><th scope="col">Breach</th></tr></thead>
      <tbody>
        {data.firstResponse && <SlaTargetRow value={data.firstResponse} zone={zone} />}
        {next && <SlaTargetRow value={next} zone={zone} />}
        {data.resolution && <SlaTargetRow value={data.resolution} zone={zone} />}
      </tbody>
    </table></div>
    <WorkFollowups workId={workId} zone={zone} sla={data} />
  </section>;
}

interface Followup { id: string; kind: string; episode: string; level: number; label: string; notify_name: string | null; state: string; next_due_at: string | null; fired_at: string | null; stopped_at: string | null; stop_reason: string | null }
function scheduledTime(step: Followup, sla: WorkSlaData, zone: string) {
  if (step.kind === "escalation") {
    const target = step.episode === "first_response" ? sla.firstResponse : sla.resolution;
    if (!target) return "No current target";
    if (target.metAt) return "Target met";
    if (target.state === "paused") return step.next_due_at
      ? `Clock paused · Previously due ${slaTime(step.next_due_at, zone)}` : "Clock paused";
  }
  return step.next_due_at ? `Due ${slaTime(step.next_due_at, zone)}` : "Awaiting next due check";
}
/** DESK-005 and DESK-021: each persisted escalation and requester reminder with its next due time, firing or stop reason. */
function WorkFollowups({ workId, zone, sla }: { workId: string; zone: string; sla: WorkSlaData }) {
  const remote = useRemote<{ items: Followup[] }>(`/work/${encodeURIComponent(workId)}/followups`, 30000);
  if (remote.error || remote.backgroundError) return <ErrorNotice error={remote.error ?? remote.backgroundError} retry={remote.refresh} />;
  if (!remote.data?.items.length) return null;
  return <div className="ticket-times"><table><caption>Escalations and reminders</caption>
    <thead><tr><th scope="col">Step</th><th scope="col">For</th><th scope="col">State</th><th scope="col">When</th></tr></thead>
    <tbody>{remote.data.items.map(f => <tr key={f.id}>
      <th scope="row">{f.kind === "escalation" ? <>
        Level {f.level} escalation · {humanize(f.episode)}
        <div>Rule · {f.label}</div>
      </> : f.label}</th>
      <td data-label="For">{f.kind === "escalation" ? f.notify_name ?? "No agent assigned" : "Requester"}</td>
      <td><Badge value={f.state} /></td>
      <td>
        {f.state === "scheduled" && scheduledTime(f, sla, zone)}
        {f.state === "fired" && <>
          {f.fired_at && <>Fired at {slaTime(f.fired_at, zone)}</>}
          {f.next_due_at && f.next_due_at !== f.fired_at && <div>Due {slaTime(f.next_due_at, zone)}</div>}
        </>}
        {f.state === "stopped" && <>{humanize(f.stop_reason)}{f.stopped_at && <> · {slaTime(f.stopped_at, zone)}</>}</>}
      </td>
    </tr>)}</tbody>
  </table></div>;
}

const targetLabels: Record<string, string> = { firstResponse: "First response", nextResponse: "Next response", resolution: "Resolution" };
/** DESK-004 report: breaches per target beside the denominator, with each ticket's resolution target. */
export function SlaReport({ value }: { value: { definition: string; denominator: number; counts: Record<string, Record<string, number>>; rows: ({ workId: string; title: string } & WorkSlaData)[] } }) {
  return <section aria-label="SLA report">
    <h2>Service levels</h2>
    <p>{value.definition} Tickets: {value.denominator}.</p>
    <div style={{ overflowX: "auto" }}><table><caption>Targets by state</caption>
      <thead><tr><th scope="col">Target</th>{["met", "breached", "running", "paused"].map(s => <th scope="col" key={s}>{humanize(s)}</th>)}</tr></thead>
      <tbody>{Object.entries(value.counts).map(([target, counts]) => <tr key={target}><th scope="row">{targetLabels[target] ?? humanize(target)}</th>{["met", "breached", "running", "paused"].map(s => <td key={s}>{counts[s] ?? 0}</td>)}</tr>)}</tbody>
    </table></div>
    <div style={{ overflowX: "auto" }}><table><caption>Resolution target per ticket</caption>
      <thead><tr><th scope="col">Ticket</th><th scope="col">Policy</th><th scope="col">State</th><th scope="col">Due</th><th scope="col">Breach</th></tr></thead>
      <tbody>{value.rows.map(row => { const zone = row.policy?.calendar?.timezone ?? "UTC"; return <tr key={row.workId}>
        <th scope="row"><a href={`#/work/${encodeURIComponent(row.workId)}`}>{row.title}</a></th><td>{row.policy?.name}</td>
        <td><Badge value={row.resolution?.state} /></td><td>{slaTime(row.resolution?.dueAt ?? null, zone)}</td>
        <td>{row.resolution?.breachedAt ? slaTime(row.resolution.breachedAt, zone) : "No breach"}</td></tr>; })}</tbody>
    </table></div>
  </section>;
}
