import { PortalCatalog } from './portal-catalog';
import { CollaborationInbox } from './work-collaboration';
import { HandoffDesk } from './handoff';
import { MyDevices } from './my-devices';
import { ServiceNotices } from './service-notices';
import { RecurringWork } from './recurring-work';
import { TeamRequests, managerDisclosure } from "./work-shares";
import { Bundles } from "./bundles";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, usePortalLocale, useSession } from "./state";
import { ErrorNotice, Hero, Notice } from "./primitives";
import type { PortalLocale } from "../platform/portal-preferences";
import type { RecordValue } from "./api";
import { Icon } from "./icons";
import { Composer } from "./work-composer";
import { useQueue } from "./queue";
import { Queue } from "./work-queue";
import { RequestDetail } from "./work-detail";
import { progressException } from "./request-facts";
import type { HeldService, PendingPerson } from "./pending-people";
export interface WorkRecord {
  id: string;
  title: string;
  state: string;
  revision: number;
  kind: string;
  sensitivity: string;
  assignee_id?: string;
  beneficiary_id: string;
  requester_id: string;
  requester_name?: string;
  assignee_name?: string;
  created_at: string;
  updated_at?: string;
  context_json?: string;
  pending_person_id?: string | null;
  beneficiary_name?: string;
  /** The same progress the open request reads; empty when nothing is outstanding. */
  progress?: RequestProgress[];
  /** Catalog services recorded on the request. */
  services?: { name: string; kind: string }[];
  intakeValues?: { id: string; name: string; value: string }[];
  attention?: RequestProgress[];
  /** DESK-001: the accountable group and the classified priority, listed for agents only. */
  group_id?: string | null;
  group_name?: string | null;
  priority?: string | null;
  department_id?: string|null;
  department_name?: string|null;
  department_kind?: string|null;
  protected_departments_json?:string;
}
export interface RequestProgress { needsAction?: boolean; title?: string; dueAt?: string; state: string; happened: string; next: string; ownerId: string | null; ownerLabel: string; }
export interface Conversation {
  satisfaction?: { responded: boolean };
  permissions?:{attachment:boolean;privateAttachment:boolean;reply:boolean;privateReply:boolean;transition:boolean;participantTransition:boolean};
  pendingPerson?: PendingPerson | null;
  heldServices?: HeldService[];
  progress?: RequestProgress[];
  work: WorkRecord;
  messages: {
    id: string;
    author_id: string;
    visibility: string;
    body: string;
    created_at: string;
  }[];
  attachments?: RecordValue[];
}
/** Today as the workbench's title row reads it: "Mon Oct 19, 2026". */
function today(locale: PortalLocale) {
  if (locale === "es-US") return new Intl.DateTimeFormat(locale, {dateStyle: "full"}).format(new Date());
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }).formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("month")} ${part("day")}, ${part("year")}`;
}

export function PortalLanguageSettings() {
  const locale = usePortalLocale(), {setPortalLocale} = useSession(), mutation = useMutation();
  const [saved, setSaved] = useState(false);
  const spanish = locale === "es-US";
  const label = spanish ? "Idioma del portal" : "Portal language";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    const result = await mutation.mutate<{locale: PortalLocale}>("/portal-preferences", {
      locale: new FormData(event.currentTarget).get("locale"),
    });
    if (result) {
      setPortalLocale(result.locale);
      setSaved(true);
    }
  }

  return <section lang={locale}>
    <Hero title={label}/>
    <form className="inline-form" onSubmit={save}>
      <label>{label}
        <select name="locale" defaultValue={locale} onChange={() => setSaved(false)} disabled={mutation.pending}>
          <option lang="en-US" value="en-US">English (United States)</option>
          <option lang="es-US" value="es-US">Español (Estados Unidos)</option>
        </select>
      </label>
      <ErrorNotice error={mutation.error}/>
      {saved && <Notice>{spanish ? "Se guardó el idioma del portal." : "Portal language saved."}</Notice>}
      <button className="action primary" disabled={mutation.pending}>{spanish ? "Guardar idioma" : "Save language"}</button>
    </form>
  </section>;
}

/** The Requests workbench (app pick): the queue on the left, the open request or a new one on the right. */
export function WorkSpace({ selectedId }: { selectedId?: string }) {
  const queue = useQueue(),
    { session } = useSession(), locale = usePortalLocale(), spanish = locale === "es-US";
  // Arriving at the app itself (no address within it) on a screen wide enough for both columns, the
  // workbench opens the newest request with an exception, as the queue's first row needing attention.
  useEffect(() => {
    if (selectedId || location.hash || !matchMedia("(min-width: 1241px)").matches) return;
    const first = queue.data?.items.find((item) => progressException(item.progress));
    if (first) location.replace(`#/work/${first.id}`);
  }, [queue.data, selectedId]);
  return (
    <div className={`workbench ${selectedId ? "has-selection" : ""}`}>
      <div className="workbench-head" lang={locale}>
        <h1>{spanish ? "Solicitudes" : "Requests"}</h1>
        <time dateTime={new Date().toISOString().slice(0, 10)}>{today(locale)}</time>
        {selectedId && (
          <a className="action primary small new-request-link" href="#/work">
            <Icon name="plus" size={16} />
            {spanish ? "Nueva solicitud" : "New request"}
          </a>
        )}
      </div>
      <div className="workbench-queue">
        <RecurringWork />
        <Queue selectedId={selectedId} />
        <TeamRequests />
      </div>
      <div className="workbench-detail">
        <HandoffDesk />
        <CollaborationInbox />
        <ServiceNotices />
        {selectedId ? (
          <RequestDetail key={selectedId} selectedId={selectedId} onChanged={queue.refresh} />
        ) : (
          <>
            <section className="new-request" aria-label={spanish ? "Una nueva solicitud" : "A new request"}>
              <span className="eyebrow">{session.workspace.name}</span>
              <Composer onSent={queue.refresh} />
              <p className="meta-sub" lang={locale}>{spanish ? "Tus gerentes directos e indirectos pueden leer los mensajes públicos de tus solicitudes. Las notas privadas del equipo de servicio y las solicitudes de RR. HH. o de acceso restringido quedan fuera de su vista." : managerDisclosure}</p>
            </section>
            <Bundles onRequested={queue.refresh} />
            <PortalCatalog />
            <MyDevices />
            <section className="decision-card" lang={locale}>
              <Icon name="approve" size={24} />
              <div>
                <h2>{spanish ? "Requiere tu decisión" : "Needs your decision"}</h2>
                <p>{spanish ? "Aquí verás las decisiones pendientes y las autorizaciones que faltan. El silencio nunca cuenta como aprobación." : "Real choices and missing authority live here. Silence never counts as approval."}</p>
              </div>
              <a className="action secondary small" href="#/decisions">{spanish ? "Ver tus decisiones" : "View your decisions"}</a>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
