import { useState, type FormEvent } from "react";
import { date, text, type RecordValue } from "./api";
import { useMutation, useRemote, useSession } from "./state";
import { ActionForm } from "./forms";
import { audienceLabel } from "./labels";
import { Empty, ErrorNotice, Facts, Hero, Loading } from "./primitives";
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

export function KnowledgeSpace({ query: initial = "" }: { query?: string }) {
  const [query, setQuery] = useState(initial),
    [search, setSearch] = useState(initial),
    [departmentId,setDepartmentId]=useState(''),departments=useDepartments(),
    list = useRemote<{ items: (RecordValue & { attachments: ArticleAttachment[]; canAttach: boolean })[] }>(
      `/knowledge?q=${encodeURIComponent(search)}${departmentId?`&departmentId=${encodeURIComponent(departmentId)}`:''}`,
    ),
    { session } = useSession();
  return (
    <>
      <Hero title="Knowledge">
        <p className="lead">
          An answer with a source. Only reviewed, current articles within your permissions appear here.
          If the answer does not fit, keep its context in a request.
        </p>
      </Hero>
      <form
        className="knowledge-search"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(query);
        }}
      >
        <label>
          Search reviewed knowledge
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button className="action secondary">Search</button>
      </form>
      <DepartmentSelect items={departments.data?.items??[]} value={departmentId} onChange={setDepartmentId} label="Knowledge workspace" empty="All service workspaces"/>
      <ErrorNotice error={departments.error} retry={departments.refresh}/>
      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <ErrorNotice error={list.error} retry={list.refresh} />
      ) : list.data?.items.length ? (
        list.data.items.map((article) => (
          <article className="connection-record" key={text(article.id)}>
            <h2>{text(article.title)}</h2>
            <p className="detail-prose">{text(article.body)}</p>
            {Array.isArray(article.sources) && article.sources.length > 0 && <ul aria-label="Article sources">{(article.sources as {id:string;title:string;href:string}[]).map(source=><li key={source.id}><a href={source.href}>{source.title}</a></li>)}</ul>}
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
                ["Reviewed", date(article.reviewed_at)],
                ["Review expires", date(article.expires_at)],
                ["Audience", audienceLabel(article.scope)],
                ["Service workspace",article.department_name??'Shared service desk'],
              ]}
            />
            {article.canAttach && (
              <AttachArticleFile path={`/knowledge/${encodeURIComponent(text(article.id))}/attachments`} onSaved={list.refresh} />
            )}
            <ActionForm
              title="This does not solve it"
              path={`/knowledge/${text(article.id)}/escalate`}
              defaults={{ deduplicationKey: crypto.randomUUID() }}
              fields={[
                {
                  name: "question",
                  label: "What do you still need?",
                  type: "textarea",
                  required: true,
                },
              ]}
              explanation="The article and its revision follow your request. You do not need to explain the context again."
              onSaved={(r) => {
                location.hash = `/work/${r.id}`;
              }}
            />
          </article>
        ))
      ) : (
        <Empty
          title={
            search ? "No current answer matched." : "No reviewed articles yet."
          }
        >
          Ask in your own words in Your work. Missing or expired guidance never
          becomes an invented answer.
        </Empty>
      )}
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
