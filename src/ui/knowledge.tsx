import { useState, type FormEvent } from "react";
import { date, text, type RecordValue } from "./api";
import { useMutation, usePortalLocale, useRemote, useSession } from "./state";
import { ActionForm } from "./forms";
import { audienceLabel } from "./labels";
import { Empty, ErrorNotice, Facts, Hero, Loading, Notice } from "./primitives";
import { KnowledgeDrafts } from './knowledge-drafts';
import { DepartmentSelect,useDepartments,departmentField } from './departments';

interface ArticleAttachment {
  id: string;
  name: string;
}

function AttachArticleFile({ path, onSaved }: { path: string; onSaved: () => void }) {
  const { mutate, error, pending } = useMutation();

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!await mutate<ArticleAttachment>(path, new FormData(form))) return;
    form.reset();
    onSaved();
  }

  return (
    <details className="evidence">
      <summary>Attach a file</summary>
      <form className="inline-form" onSubmit={upload}>
        <label>Article file (up to 20 MiB)<input name="file" type="file" required disabled={pending} /></label>
        <ErrorNotice error={error} />
        <div className="button-row">
          <button className="action primary" disabled={pending}>{pending ? "Uploading…" : "Upload attachment"}</button>
        </div>
      </form>
    </details>
  );
}
const copy = {
  "en-US": {
    title: "Knowledge",
    intro: "An answer with a source. Only reviewed, current articles within your permissions appear here. If the answer does not fit, keep its context in a request.",
    searchLabel: "Search reviewed knowledge", search: "Search",
    workspace: "Knowledge workspace", all: "All service workspaces", shared: "Shared service desk",
    sources: "Article sources", reviewed: "Reviewed", expires: "Review expires", audience: "Audience", team: "Service workspace",
    escalate: "This does not solve it", need: "What do you still need?", send: "Save",
    context: "The article and its revision follow your request. You do not need to explain the context again.",
    noMatch: "No current answer matched.", empty: "No reviewed articles yet.",
    ask: "Ask in your own words in Your work. Missing or expired guidance never becomes an invented answer.",
  },
  "es-US": {
    title: "Base de conocimientos",
    intro: "Encuentra respuestas con sus fuentes. Aquí aparecen los artículos revisados que siguen vigentes y que tienes permiso para leer. Si la respuesta no te sirve, puedes adjuntar el artículo a una solicitud.",
    searchLabel: "Buscar artículos revisados", search: "Buscar",
    workspace: "Equipo de servicio del artículo", all: "Todos los equipos de servicio", shared: "Mesa de servicio compartida",
    sources: "Fuentes del artículo", reviewed: "Revisado el", expires: "La revisión vence el", audience: "Quién puede leerlo", team: "Equipo de servicio",
    escalate: "Esto no resuelve mi problema", need: "¿Qué necesitas todavía?", send: "Enviar solicitud",
    context: "Tu solicitud incluye este artículo y su versión. Puedes continuar sin repetir el contexto.",
    noMatch: "No se encontraron respuestas vigentes.", empty: "Todavía no hay artículos revisados.",
    ask: "Describe lo que necesitas en Solicitudes.",
  },
};
const spanishAudience = {employees: "Empleados", operators: "Equipo de servicio", hr: "Solo RR. HH."};

export function KnowledgeSpace({ query: initial = "" }: { query?: string }) {
  const locale = usePortalLocale(), spanish = locale === "es-US", labels = copy[locale];
  const [query, setQuery] = useState(initial),
    [search, setSearch] = useState(initial),
    [departmentId,setDepartmentId]=useState(''),departments=useDepartments(),
    list = useRemote<{ items: (RecordValue & { translation?: { title: string; body: string }; attachments: ArticleAttachment[]; canAttach: boolean })[] }>(
      `/knowledge?q=${encodeURIComponent(search)}${departmentId?`&departmentId=${encodeURIComponent(departmentId)}`:''}${spanish?'&locale=es-US':''}`,
    ),
    { session } = useSession();
  return (
    <>
      <section lang={locale}>
        <Hero title={labels.title}>
          <p className="lead">{labels.intro}</p>
        </Hero>
        <form
          className="knowledge-search"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(query);
          }}
        >
          <label>
            {labels.searchLabel}
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button className="action secondary">{labels.search}</button>
        </form>
        <DepartmentSelect items={departments.data?.items??[]} value={departmentId} onChange={setDepartmentId} label={labels.workspace} empty={labels.all}/>
        <ErrorNotice error={departments.error} retry={departments.refresh}/>
        {list.loading ? (
          <Loading />
        ) : list.error ? (
          <ErrorNotice error={list.error} retry={list.refresh} />
        ) : list.data?.items.length ? (
          list.data.items.map((article) => (
            <article className="connection-record" key={text(article.id)}>
              {spanish && !article.translation && <Notice>Este artículo aún no está disponible en español. A continuación se muestra la versión en inglés.</Notice>}
              <div lang={article.translation ? locale : "en-US"}>
                <h2>{article.translation?.title ?? text(article.title)}</h2>
                <p className="detail-prose">{article.translation?.body ?? text(article.body)}</p>
              </div>
              {Array.isArray(article.sources) && article.sources.length > 0 && <ul aria-label={labels.sources}>{(article.sources as {id:string;title:string;href:string}[]).map(source=><li key={source.id}><a href={source.href}>{source.title}</a></li>)}</ul>}
             {article.attachments.length > 0 && (
              <ul aria-label="Article attachments">
                {article.attachments.map(file => (
                  <li key={file.id}>
                    <a href={`/api/v1/knowledge/${encodeURIComponent(text(article.id))}/attachments/${encodeURIComponent(file.id)}`}>
                      {file.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
             <Facts
                entries={[
                  [labels.reviewed, date(article.reviewed_at, locale)],
                  [labels.expires, date(article.expires_at, locale)],
                  [labels.audience, spanish ? spanishAudience[article.scope as keyof typeof spanishAudience] : audienceLabel(article.scope)],
                  [labels.team,article.department_name??labels.shared],
                ]}
              />
             {article.canAttach && (
              <AttachArticleFile path={`/knowledge/${encodeURIComponent(text(article.id))}/attachments`} onSaved={list.refresh} />
            )}
             <ActionForm
                title={labels.escalate}
                submit={labels.send}
                savingLabel={spanish ? "Enviando…" : undefined}
                path={`/knowledge/${text(article.id)}/escalate`}
                defaults={{ deduplicationKey: crypto.randomUUID() }}
                fields={[
                  {
                    name: "question",
                    label: labels.need,
                    type: "textarea",
                    required: true,
                  },
                ]}
                explanation={labels.context}
                onSaved={(r) => {
                  location.hash = `/work/${r.id}`;
                }}
              />
            </article>
          ))
        ) : (
          <Empty title={search ? labels.noMatch : labels.empty}>{labels.ask}</Empty>
        )}
      </section>
      {session.principal.roles.some((r) =>
        ["owner", "operator", "hr"].includes(r),
      ) && (
        <ActionForm
          title="Publish reviewed knowledge"
          path="/knowledge"
          fields={[
            { name: "title", label: "Article title", required: true },
            ...(session.principal.roles.includes('owner')?[departmentField(departments.data?.items??[])]:[]),
            {
              name: "body",
              label: "Guidance, source and limitations",
              type: "textarea",
              required: true,
            },
            { name: "titleEsUS", label: "Title in Spanish (optional)" },
            { name: "bodyEsUS", label: "Body in Spanish (optional)", type: "textarea", hint: "Provide both Spanish fields to publish a Spanish version." },
            {
              name: "scope",
              label: "Audience",
              type: "select",
              required: true,
              options: [
                { value: "employees", label: "Employees" },
                { value: "operators", label: "Service operators" },
                { value: "hr", label: "HR only" },
              ],
            },
            {
              name: "expiresAt",
              label: "Review expiry",
              type: "datetime-local",
              required: true,
            },
            {
              name: "review",
              label: "I have reviewed this guidance",
              type: "checkbox",
            },
          ]}
          onSaved={list.refresh}
        />
      )}
      <KnowledgeDrafts onPublished={list.refresh}/>
    </>
  );
}
