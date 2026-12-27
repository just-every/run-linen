/** The ticket, its queue and the escalation note use the policy's time zone.
 * Keep partial minutes visible when a pause moves a deadline between minutes. */
export function slaTime(value: string | null, zone = "UTC") {
  if (!value) return "Clock paused";
  const at = new Date(value);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    second: at.getUTCSeconds() || at.getUTCMilliseconds() ? "2-digit" : undefined,
    timeZoneName: "short",
  }).format(at);
}
