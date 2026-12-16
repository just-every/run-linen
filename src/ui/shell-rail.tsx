import { useEffect, useRef, useState } from "react";
import { recordedEvent, request } from "./api";
import { Icon } from "./icons";
import { useSession } from "./state";
import { isOpen, useQueue } from "./queue";
import type { DomainRecord } from "./decisions";
import type { FulfilmentDecision } from "./fulfilment-decisions";

/** Sections the Settings item stands for; Settings opens on Connections & setup. */
export const settingsSections = [
  ["connections", "Connections & setup"],
  ["sandboxes", "Configuration sandboxes"],
  ["billing", "Pricing & budgets"],
  ["members", "People & permissions"],
  ["grants", "Standing authority"],
  ["operations", "Effects & takeover"],
  ["plans", "Execution plans"],
  ["notifications", "Delivery & notifications"],
  ["imports", "Existing desk & backups"],
] as const;

const operatorRoles = ["owner", "operator", "hr", "auditor"];

/** The slim labelled rail of the app pick: every screen Linen has, by the name its rail uses. */
export function RailNav({ section }: { section: string }) {
  const { session } = useSession(),
    operator = session.principal.roles.some((r) => operatorRoles.includes(r)),
    queue = useQueue(),
    [waiting, setWaiting] = useState<number>(),
    [recorded, setRecorded] = useState(0);
  const open = queue.data?.items.filter(isOpen).length;
  // What waits on this person in Decisions: the business choices, and the catalog approvals they hold. Read again
  // on each screen change, queue refresh and accepted write, so a recorded choice, approval or request moves the count.
  useEffect(() => {
    const bump = () => setRecorded((n) => n + 1);
    window.addEventListener(recordedEvent, bump);
    return () => window.removeEventListener(recordedEvent, bump);
  }, []);
  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal;
    Promise.all([
      request<{ items: DomainRecord[] }>("/decisions", { signal }),
      request<{ items: FulfilmentDecision[] }>("/fulfilment-decisions", { signal }),
      request<{items:unknown[]}>("/approval-stages",{signal}),
    ]).then(
      ([choices, approvals, stages]) => setWaiting(choices.items.filter((d) => d.data.state === "needs-decision").length + approvals.items.length + stages.items.length),
      () => signal.aborted || setWaiting(undefined),
    );
    return () => controller.abort();
  }, [section, queue.data, recorded]);
  type Link = [key: string, label: string, icon: string, count?: number, staffOnly?: boolean];
  const groups: [string, Link[]][] = [
    ["Inbox", [
      ["work", "Requests", "inbox", open],
      ["decisions", "Decisions", "approve", waiting],
    ]],
    ["Service desk", [
      ["walkup", "Walk-up desk", "user", undefined, true],
      ["incidents", "Incidents", "alert"],
      ["changes", "Changes", "swap", undefined, true],
      ["knowledge", "Knowledge", "book"],
    ]],
  ];
  if (operator) groups.push(
    ["Directory", [
      ["lifecycle", "People", "user"],
      ["assets", "Devices", "laptop"],
      ["software-assets", "Software", "cube"],
    ]],
    ["Workspace", [
      ["reports", "Reports", "chart"],
      ["connections", "Settings", "gear"],
    ]],
  );
  const current = section === "software-licenses" ? "software-assets" : settingsSections.some(([key]) => key === section) ? "connections" : section,
    rail = useRef<HTMLElement>(null);
  // The rail scrolls on its own when the open More list is taller than the screen: keep the current item in view.
  useEffect(() => {
    const nav = rail.current, active = nav?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!nav || !active || nav.scrollHeight <= nav.clientHeight) return;
    const top = active.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop, bottom = top + active.offsetHeight;
    if (bottom > nav.scrollTop + nav.clientHeight) nav.scrollTop = bottom - nav.clientHeight + 16;
    else if (top < nav.scrollTop) nav.scrollTop = top - 16;
  }, [section]);
  const more: [string, [string, string][]][] = [
    ["Services", [
      ["services", "Service ownership"],
      ["commitments", "Continuing commitments"],
    ]],
  ];
  if (operator) more.push(
    ["Operations", [
      ["suppliers", "Suppliers & handoffs"],
      ["problems", "Causes & prevention"],
      ["projects", "IT projects"],
    ]],
    ["Improvement", [
      ["research", "Research & evidence"],
      ["engineering", "Engineering & adoption"],
      ["capabilities", "Verified reusable repairs"],
      ["simplifications", "Service simplification"],
    ]],
  );
  return (
    <nav className="rail" aria-label="Main navigation" ref={rail}>
      <ul>
        {groups.map(([name, links]) => (
          <li key={name} className="rail-group">
            <span className="rail-label" aria-hidden="true">{name}</span>
            <ul aria-label={name}>
              {links.filter(([, , , , staffOnly]) => !staffOnly || operator).map(([key, label, icon, count]) => (
                <li key={key}>
                  <a href={`#/${key}`} className={current === key ? "active" : ""} aria-current={current === key ? "page" : undefined}>
                    <Icon name={icon} size={20} />
                    <span>{label}</span>
                    {Boolean(count) && <span className={`rail-count ${key === "work" ? "strong" : ""}`}>{count}</span>}
                  </a>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <details className="rail-more" open={more.some(([, links]) => links.some(([key]) => key === section)) || undefined}>
        <summary>More</summary>
        {more.map(([name, links]) => (
          <ul key={name} aria-label={name}>
            {operator && <li className="rail-label" aria-hidden="true">{name}</li>}
            {links.map(([key, label]) => (
              <li key={key}>
                <a href={`#/${key}`} className={section === key ? "active" : ""} aria-current={section === key ? "page" : undefined}>{label}</a>
              </li>
            ))}
          </ul>
        ))}
      </details>
      {/* The pick's lower-left papercut, in flow under the last item: it fills only the rail's free corner. */}
      <div className="rail-foliage" aria-hidden="true">
        <div className="rail-foliage-art" />
      </div>
    </nav>
  );
}

/** Settings pages share one sub-navigation under their heading. */
export function SettingsTabs({ section }: { section: string }) {
  return (
    <nav className="tabs" aria-label="Settings">
      {settingsSections.map(([key, label]) => (
          <a key={key} href={`#/${key}`} className={section === key ? "active" : ""} aria-current={section === key ? "page" : undefined}>
            {label}
        </a>
      ))}
    </nav>
  );
}
