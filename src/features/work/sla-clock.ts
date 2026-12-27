import { businessMinuteTest, validateCalendar, type BusinessCalendar } from "./calendar";
/** DESK-004: pure SLA arithmetic. A minute counts toward a target when it is working time on the
 * policy's calendar (every minute for calendar hours) and outside every applicable waiting-on pause. */
export interface SlaPause { waiting_on: string | null; paused_at: string; resumed_at: string | null; status?: string | null }
export interface SlaTargetState {
  target: "first_response" | "next_response" | "resolution";
  startedAt: string;
  dueAt: string | null;
  metAt: string | null;
  state: "met" | "breached" | "running" | "paused";
  breachedAt: string | null;
}
const HORIZON = 5270400;
/** The due instant, or null while an open pause holds the clock before the target is reached. */
export function slaDue(start: string, minutes: number, calendar: BusinessCalendar | null, pauses: SlaPause[]) {
  if (calendar) validateCalendar(calendar);
  const working = calendar ? businessMinuteTest(calendar) : null;
  const held = pauses.map((p) => [Date.parse(p.paused_at), p.resumed_at ? Date.parse(p.resumed_at) : Infinity] as const)
    .filter(([from, to]) => from < to)
    .sort((a, b) => a[0] - b[0]);
  let t = Date.parse(start), remaining = minutes * 60000, index = 0;
  for (let step = 0; remaining && step < HORIZON; step++) {
    while (index < held.length && held[index][1] <= t) index++;
    const pause = held[index];
    if (pause && pause[0] <= t) {
      if (pause[1] === Infinity) return null;
      t = pause[1];
      continue;
    }
    // A wait can start or finish partway through a working minute, even the last one.
    // Without business hours the entire interval up to the next pause counts.
    const boundary = working ? (Math.floor(t / 60000) + 1) * 60000 : Infinity;
    const counts = !working || working(t);
    const end = Math.min(counts ? t + remaining : Infinity, pause?.[0] ?? Infinity, boundary);
    if (counts) remaining -= end - t;
    t = end;
  }
  return remaining ? null : new Date(t).toISOString();
}
export function targetState(target: SlaTargetState["target"], startedAt: string, minutes: number, metAt: string | null,
  calendar: BusinessCalendar | null, pauses: SlaPause[], at: string): SlaTargetState {
  // A later wait cannot move a completed target. If the answer itself arrived
  // during a wait, count only the part of that wait up to the answer.
  const relevant = metAt ? pauses.filter(p => p.paused_at < metAt).map(p =>
    !p.resumed_at || p.resumed_at > metAt ? { ...p, resumed_at: metAt } : p) : pauses;
  const dueAt = slaDue(startedAt, minutes, calendar, relevant);
  const late = dueAt !== null && (metAt ? metAt > dueAt : at > dueAt);
  return {
    target, startedAt, dueAt, metAt,
    state: late ? "breached" : metAt ? "met" : dueAt === null ? "paused" : "running",
    breachedAt: late ? dueAt : null,
  };
}
