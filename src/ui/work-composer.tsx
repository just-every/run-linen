import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiFailure, text, type RecordValue } from "./api";
import { useMutation, usePortalLocale, useRemote, useSession } from "./state";
import { Icon } from "./icons";
import { ErrorNotice, Notice } from "./primitives";
import { draftKey, readDraft, writeDraft } from "./drafts";
import type { PendingPerson } from "./pending-people";
import { ResponseTools } from './response-tools';
import { KnowledgeSuggestions, type OfferedArticles } from "./knowledge-suggestions";
import { useTriage } from "./work-triage";
import { TemplatePicker, type TicketDraft } from "./work-templates";
import type { Department } from './departments';
export function Composer({
  workId,
  onSent,
  privateReply,
  attachmentAccess,
}: {
  workId?: string;
  privateReply?: boolean;
  attachmentAccess?:{public:boolean;private:boolean};
  onSent: () => void;
}) {
  const [noticeOffer, setNoticeOffer] = useState<{body:string;items:{id:string;message:string}[]} | null>(null);
  const [body, setBody] = useState(""),
    [visibility, setVisibility] = useState("public"),
    [file, setFile] = useState<File | null>(null),
    [attachmentName, setAttachmentName] = useState(""),
    [uploadError, setUploadError] = useState<unknown>(null),
    [uploading, setUploading] = useState(false),
    // KB-003: articles offered for exactly this text, or null when none were asked for yet.
    [offer, setOffer] = useState<{ body: string; value: OfferedArticles | null } | null>(null),
    [solvedTitle, setSolvedTitle] = useState(""),
    // DESK-015: the record template a new ticket started from; its title, type and details go with the request.
    [template, setTemplate] = useState<TicketDraft | null>(null);
  const key = useRef<string>(crypto.randomUUID()),
    fileInput = useRef<HTMLInputElement>(null),
    field = useRef<HTMLTextAreaElement>(null),
    mutation = useMutation(),
    { session } = useSession(), locale = usePortalLocale(), spanish = locale === "es-US";
  const privateAllowed = privateReply ?? session.principal.roles.some((r) =>
    ["owner", "operator", "hr"].includes(r),
  );
  // The service team can start a request for another person's account; a service chosen for it is theirs.
  const members = useRemote<RecordValue[]>(privateAllowed && !workId ? "/members" : null),
    others = (members.data ?? []).filter((m) => m.active && m.id !== session.user.id).sort((a, b) => text(a.name).localeCompare(text(b.name))),
    pendingPeople = useRemote<{items: PendingPerson[]}>(privateAllowed && !workId ? "/pending-people" : null),
    [forId, setForId] = useState(() => {
      const pending = new URLSearchParams(typeof location === "undefined" ? "" : location.hash.split("?")[1]).get("pending");
      return pending ? `pending:${pending}` : "";
    }),
    [catalogIds, setCatalogIds] = useState<string[]>([]),
    pendingId = forId.startsWith("pending:") ? forId.slice(8) : null,
    catalog = useRemote<{items: RecordValue[]}>(pendingId ? "/catalog" : null);
  const [savedDraftKey, setSavedDraftKey] = useState<string | null>(null);
  const [departmentId,setDepartmentId]=useState(''),departments=useRemote<{items:Department[]}>(!workId?'/departments':null);
  const intake = useRemote<{fields: {id:string; name:string; options:string[]; kinds:string[]}[]}>(!workId ? '/desk-intake' : null);
  const [fieldValues, setFieldValues] = useState<Record<string,string>>({});
  const kind = !template || template.kind === 'request' ? 'service_request' : template.kind;
  const intakeFields = (intake.data?.fields ?? []).filter(field => field.kinds.includes(kind));
  const [draftError, setDraftError] = useState(false);
  useEffect(() => {
    let active = true;
    setSavedDraftKey(null);
    setDraftError(false);
    setBody("");
    setVisibility("public");
    setFile(null);
    setAttachmentName("");
    setDepartmentId('');
    setFieldValues({});
    draftKey(session, workId).then(storageKey => {
      if (!active) return;
      try {
        const draft = readDraft(sessionStorage, storageKey, privateAllowed);
        setBody(draft.body);
        setVisibility(draft.visibility);
        setAttachmentName(draft.attachmentName ?? "");
        setDepartmentId(draft.departmentId??'');
        setFieldValues(draft.fieldValues ?? {});
        key.current = draft.messageId ?? crypto.randomUUID();
      } catch { setDraftError(true); }
      setSavedDraftKey(storageKey);
    }).catch(() => { if (active) setDraftError(true); });
    return () => { active = false; };
  }, [session.csrfToken, session.principal.userId, session.principal.workspaceId, privateAllowed, workId]);
  function updateDraft(nextBody: string, nextVisibility: string, nextAttachmentName = attachmentName,nextDepartmentId=departmentId, nextFields=fieldValues) {
    if (nextBody !== offer?.body) setOffer(null);
    if (nextBody !== noticeOffer?.body) setNoticeOffer(null);
    setSolvedTitle("");
    setBody(nextBody);
    setVisibility(nextVisibility);
    setAttachmentName(nextAttachmentName);
    setFieldValues(nextFields);
    if (savedDraftKey) {
      try { writeDraft(sessionStorage, savedDraftKey, { body: nextBody, visibility: nextVisibility, messageId: key.current, attachmentName: nextAttachmentName,departmentId:nextDepartmentId,
        ...(Object.keys(nextFields).length ? { fieldValues: nextFields } : {}) }); }
      catch { setDraftError(true); }
    }
  }
  // DESK-018: r writes a shared reply and n a private note on the open ticket.
  useTriage(workId, (action) => {
    if (action !== "reply" && action !== "note") return;
    updateDraft(body, action === "note" && privateAllowed ? "private" : "public");
    field.current?.focus();
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (attachmentName && !file) return;
    setUploadError(null);
    // CHANNEL-008: an exact service-name match offers only notices this person can currently read.
    if (!workId && !forId && noticeOffer?.body !== body) {
      const found = await mutation.mutate<{items:{id:string;message:string}[]}>("/service-notices/suggestions", { question: body });
      if (!found) return;
      setNoticeOffer({body,items:found.items});
      if (found.items.length) return;
    }
    // A new request for yourself is first checked against reviewed knowledge.
    if (!workId && !forId && offer?.body !== body) {
      const found = await mutation.mutate<{ id: string | null; items: RecordValue[] }>("/knowledge/suggestions", { question: body });
      if (!found) return;
      const value = found.id && found.items.length ? { id: found.id, items: found.items } : null;
      setOffer({ body, value });
      if (value) return;
    }
    // Pressing Send again on the same text after an offer is sending anyway.
    await send(!workId && !forId && offer?.body === body ? offer.value?.id ?? null : null);
  }
  async function send(suggestionId: string | null) {
    if(!workId&&(departments.loading||departments.error||intake.loading||intake.error))return;
    if(!workId&&departmentId&&!departments.data?.items.some(d=>d.id===departmentId&&d.active)) {setUploadError(new Error('The selected service workspace is unavailable. Choose a current team before sending.'));return;}
    const selections = Object.fromEntries(intakeFields.filter(field => field.options.includes(fieldValues[field.id]))
      .map(field => [field.id, fieldValues[field.id]]));
    const result = await mutation.mutate<RecordValue>(
      workId ? `/work/${workId}/messages` : "/work",
      workId
        ? { body, visibility, sourceMessageId: key.current }
        : {
            title: template?.title ?? body.trim().split("\n")[0].slice(0, 150),
            body,
            deduplicationKey: key.current,
            ...(departmentId?{departmentId}:{}),
            ...(Object.keys(selections).length ? { fieldValues: selections } : {}),
            ...(template ? { kind: template.kind, context: template.context } : {}),
            ...(pendingId ? { pendingPersonId: pendingId, catalogIds } : forId ? { beneficiaryId: forId } : {}),
            ...(suggestionId ? { suggestionId } : {}),
          },
    );
    if (!result) return;
    const target = workId ?? String(result.id);
    if (file) {
      setUploading(true);
      try {
        const response = await fetch(`/api/v1/work/${target}/attachments`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "X-Linen-CSRF": session.csrfToken,
            "X-Filename": file.name,
            "X-Visibility": visibility,
            "Content-Type": file.type || "application/octet-stream",
          },
          body: file,
        });
        if (!response.ok) {
          const data = (await response.json()) as {
            error?: { message?: string };
          };
          throw new ApiFailure(
            response.status,
            "attachment_failed",
            `Your message was saved, but the attachment was not. ${data.error?.message ?? "Select it and send again."}`,
          );
        }
        setFile(null);
      } catch (error) {
        setUploadError(error);
        return;
      } finally {
        setUploading(false);
      }
    }
    updateDraft("", visibility, "",'',{});
    setDepartmentId('');
    setTemplate(null);
    setOffer(null);
    setForId("");
    setCatalogIds([]);
    key.current = crypto.randomUUID();
    onSent();
    if (!workId) location.hash = `/work/${target}`;
  }
  return (
    <form
      className={`composer ${visibility === "private" ? "composer-private" : ""}`}
      onSubmit={submit}
      lang={locale}
    >
      {workId && session.principal.roles.some(r => ['owner','operator'].includes(r)) && <ResponseTools key={workId} workId={workId} onInsert={value => updateDraft(body ? `${body}\n\n${value}` : value, visibility)} />}
      {!workId && <TemplatePicker onPick={(draft) => { setTemplate(draft); if (draft) updateDraft(draft.body, visibility); }} />}
      <label className="composer-label" htmlFor="conversation-message">
        {visibility === "private" && <Icon name="lock" />}
        {visibility === "private"
          ? "A private note for the service team"
          : workId
            ? (spanish ? "Continúa la conversación" : "Keep the conversation going")
            : (spanish ? "¿Qué te ayudaría a trabajar mejor?" : "What would make work easier?")}
      </label>
      <textarea
        id="conversation-message"
        ref={field}
        value={body}
        onChange={(event) => updateDraft(event.target.value, visibility)}
        placeholder={
          workId
            ? (spanish ? "Agrega un detalle, cambia una fecha o cuéntanos qué sigue fallando…" : "Add a detail, change a date, or tell us what is still not working…")
            : (spanish ? "Describe lo que necesitas. Puedes enviar tu solicitud sin elegir categoría ni buscar quién la apruebe." : "Ask in your own words. You don’t need to find a category or an approver.")
        }
        rows={3}
        disabled={!savedDraftKey && !draftError}
        required
        maxLength={50000}
      />
      {intakeFields.map(({id,name,options}) => <label key={id}>{name} {spanish ? "(opcional)" : "(optional)"}
        <select aria-label={`${name} ${spanish ? "(opcional)" : "(optional)"}`} value={options.includes(fieldValues[id]) ? fieldValues[id] : ''} onChange={event => {
          const next = { ...fieldValues };
          if (event.target.value) next[id] = event.target.value;
          else delete next[id];
          updateDraft(body, visibility, attachmentName, departmentId, next);
        }}>
          <option value="">{spanish ? "Selecciona si lo sabes" : "Choose if known"}</option>
          {options.map(option => <option key={option}>{option}</option>)}
        </select>
      </label>)}
      <ErrorNotice error={intake.error} retry={intake.refresh}/>
      {!workId&&Boolean(departments.data?.items.length||departmentId)&&<label>{spanish ? "Equipo de servicio (opcional)" : "Service workspace (optional)"}<select aria-label={spanish ? "Equipo de servicio (opcional)" : "Service workspace (optional)"} value={departmentId} onChange={e=>{setDepartmentId(e.target.value);updateDraft(body,visibility,attachmentName,e.target.value);}}><option value="">{spanish ? "La mesa de servicio asignará tu solicitud" : "Let the shared service desk route this"}</option>{departmentId&&!departments.data?.items.some(d=>d.id===departmentId&&d.active)&&<option value={departmentId} disabled>{spanish ? "El equipo seleccionado ya no está disponible" : "Previously selected workspace is unavailable"}</option>}{departments.data?.items.filter(d=>d.active).map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      <ErrorNotice error={departments.error} retry={departments.refresh}/>
      <div className="composer-tools">
        {(attachmentAccess?.[visibility==='private'?'private':'public']??true) && <label className="file-picker">
          <Icon name="attachment" />
          <span>{file?.name || attachmentName || (spanish ? "Adjuntar un archivo" : "Attach a file")}</span>
          <input
            ref={fileInput}
            type="file"
            disabled={!savedDraftKey && !draftError}
            aria-label={spanish ? "Adjuntar un archivo" : "Attach a file"}
            onChange={(event) => {
              const selected = event.target.files?.[0] ?? null;
              setFile(selected);
              updateDraft(body, visibility, selected?.name ?? "");
            }}
          />
        </label>}
        {(file || attachmentName) && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              if (fileInput.current) fileInput.current.value = "";
              setFile(null);
              updateDraft(body, visibility, "");
            }}
          >
            {spanish ? "Quitar archivo" : "Remove file"}
          </button>
        )}
        {!workId && privateAllowed && (
          <label className="visibility-picker">
            <Icon name="user" />
            <select aria-label="Request for" value={forId} onChange={(event) => {setForId(event.target.value); setCatalogIds([]);}}>
              <option value="">For me</option>
              {others.map((m) => (
                <option key={text(m.id)} value={text(m.id)}>
                  For {text(m.name)}
                </option>
              ))}
              {pendingPeople.data?.items.filter(p => p.state === "pending").map(p => (
                <option key={p.id} value={`pending:${p.id}`}>For {p.name} · waiting for account</option>
              ))}
            </select>
          </label>
        )}
        {workId && privateAllowed && (
          <label className="visibility-picker">
            <Icon name="lock" />
            <select
              aria-label="Message visibility"
              value={visibility}
              onChange={(event) => updateDraft(body, event.target.value)}
            >
              <option value="public">Shared reply</option>
              <option value="private">Private note</option>
            </select>
          </label>
        )}
        <button
          className="send"
          type="submit"
          disabled={mutation.pending || uploading || !body.trim() || Boolean(attachmentName && !file)||(!workId&&(departments.loading||Boolean(departments.error)||intake.loading||Boolean(intake.error)))}
          aria-label={mutation.pending ? (spanish ? "Enviando mensaje" : "Sending message") : (spanish ? "Enviar mensaje" : "Send message")}
        >
          <span>{mutation.pending || uploading ? (spanish ? "Enviando…" : "Sending…") : (spanish ? "Enviar" : "Send")}</span>
          <Icon name="arrow" />
        </button>
      </div>
      {!workId && privateAllowed && <p><a href="#/lifecycle">Add a person without an account</a></p>}
      {pendingId && <>
        <Notice>These services will wait until this person signs in with their reviewed work email.</Notice>
        <fieldset className="checkbox-group">
          <legend>Services to prepare</legend>
          {catalog.data?.items.map(service => <label className="checkbox-field" key={text(service.id)}>
            <input type="checkbox" value={text(service.id)} checked={catalogIds.includes(text(service.id))}
              onChange={event => setCatalogIds(ids => event.target.checked ? [...ids, text(service.id)] : ids.filter(id => id !== service.id))} />
            <span>{text(service.name)}{service.department_name?` · ${text(service.department_name)}`:''}</span>
          </label>)}
          {catalog.data && !catalog.data.items.length && <p>No catalog services are available yet. Add them in Connections &amp; setup before sending this request.</p>}
        </fieldset>
        <ErrorNotice error={catalog.error} retry={catalog.refresh} />
      </>}
      <ErrorNotice error={pendingPeople.error} retry={pendingPeople.refresh} />
      {visibility === "private" && (
        <small>
          This note is hidden from employees without service-team access.
        </small>
      )}
      {!workId && noticeOffer?.body === body && noticeOffer.items.length > 0 && <section aria-label="A matching service notice">
        <Notice><strong>This may be the interruption you are seeing</strong>
          {noticeOffer.items.map(n=><p key={n.id}>{n.message}</p>)}
          <p>Send again to file your own request. This notice does not mark your work as recovered.</p>
        </Notice>
      </section>}
      {offer?.value && offer.body === body && (
        <KnowledgeSuggestions
          offer={offer.value}
          sending={mutation.pending || uploading}
          onSendAnyway={() => send(offer.value!.id)}
          onSolved={(title) => {
            updateDraft("", visibility, "", departmentId, {});
            setOffer(null);
            if (fileInput.current) fileInput.current.value = "";
            setFile(null);
            key.current = crypto.randomUUID();
            setSolvedTitle(title);
          }}
        />
      )}
      {solvedTitle && <Notice>Glad “{solvedTitle}” solved it. Nothing was sent; ask again any time.</Notice>}
      <ErrorNotice error={mutation.error} />
      <ErrorNotice error={uploadError} />
      {attachmentName && !file && <Notice>Reselect the attachment before sending, or remove it.</Notice>}
      {draftError && <Notice>Draft storage is unavailable. Keep this page open until you send your message.</Notice>}
    </form>
  );
}
