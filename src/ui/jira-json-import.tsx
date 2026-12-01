import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ErrorNotice, Notice } from './primitives';
import { useMutation, useRemote } from './state';

const base = '/adoption/jira-imports';
const maxBytes = 1024 * 1024;
interface Input { account: string; files: { name: string; base64: string }[] }
interface Omission { field?: string; reason: string }
interface Review {
  fingerprint: string;
  issueKeys: Record<string, string>;
  jiraCounts: { issues: number; publicComments: number; privateComments: number; omittedComments: number };
  omissions: string[];
  diagnostics: { message: string }[];
  records: { sourceId: string; targets: { id: string }[]; omissions: Omission[] }[];
}
interface Job { id: string; state: string; checkpoint: number; total: number }
interface ImportedTicket { id: string; issueKey: string }

async function savedFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 32768) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return { name: file.name, base64: btoa(chunks.join('')) };
}

export function JiraJsonImport() {
  const action = useMutation();
  const jobs = useRemote<{ jobs: Job[] }>(base);
  const [review, setReview] = useState<{ input: Input; report: Review; operationKey: string }>();
  const [active, setActive] = useState<Job>();
  const applied = useRemote<{ tickets: ImportedTicket[] }>(active?.state === 'completed' ? `${base}/${active.id}/tickets` : null);
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState<unknown>(null);
  const [accepted, setAccepted] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function clearReview() {
    setReview(undefined);
    setAccepted(false);
    setFileError(null);
    action.clearError();
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    clearReview();
    setActive(undefined);
    setBusy(true);
    try {
      const files = form.getAll('files').filter((value): value is File => value instanceof File && Boolean(value.name));
      if (!files.length || files.length > 30 || files.some(file => !file.size) || files.reduce((size, file) => size + file.size, 0) > maxBytes) {
        throw new Error('Choose 1–30 nonempty JSON files totaling at most 1 MiB.');
      }
      const input = { account: String(form.get('account')).trim(), files: await Promise.all(files.map(savedFile)) };
      const report = await action.mutate<Review>(`${base}/dry-run`, { input });
      if (report) setReview({ input, report, operationKey: crypto.randomUUID() });
    } catch (error) {
      setFileError(error);
    } finally {
      setBusy(false);
    }
  }

  async function apply(job?: Job) {
    setFileError(null);
    setBusy(true);
    try {
      if (!job && review && accepted) {
        job = await action.mutate<Job>(base, { input: review.input, reviewedFingerprint: review.report.fingerprint,
          operationKey: review.operationKey, acceptOmissions: true });
      }
      if (!job) return;
      let current: Job = job;
      setActive(current);
      while (mounted.current && (current.state === 'queued' || current.state === 'applying')) {
        const next = await action.mutate<Job>(`${base}/${current.id}/resume`, {});
        if (!next || !mounted.current) break;
        setActive(next);
        if (next.state === current.state && next.checkpoint === current.checkpoint) break;
        current = next;
      }
    } finally {
      setBusy(false);
      if (mounted.current) jobs.refresh();
    }
  }

  const report = review?.report;
  const jobsToShow = jobs.data?.jobs.filter(job => job.id !== active?.id) ?? [];
  const unfinished = jobsToShow.filter(job => ['queued','applying'].includes(job.state));
  const lastCompleted = jobsToShow.find(job => job.state === 'completed');
  return <section className="history" aria-labelledby="jira-import-title">
    <h2 id="jira-import-title">Import Jira Service Management history</h2>
    <form className="inline-form" onSubmit={preview} onChange={clearReview}>
      <p>Add saved Jira Cloud issue or issue-search JSON and any saved JSM comment pages. Use your Jira Cloud subdomain as the site slug.</p>
      <label>Jira site slug<input name="account" required pattern="[a-z0-9][a-z0-9\-]{0,79}" placeholder="your-company" disabled={busy} /></label>
      <label>Saved Jira JSON files<input name="files" type="file" accept=".json,application/json" multiple required disabled={busy} /></label>
      <button className="action secondary" disabled={busy}>Preview Jira import</button>
    </form>
    <ErrorNotice error={fileError ?? action.error} />
    {report && <section>
      <h3>Jira import preview</h3>
      <dl className="meta-line">
        <div><dt>Issues</dt><dd>{report.jiraCounts.issues}</dd></div>
        <div><dt>Public comments</dt><dd>{report.jiraCounts.publicComments}</dd></div>
        <div><dt>Private comments</dt><dd>{report.jiraCounts.privateComments}</dd></div>
        <div><dt>Omitted comments</dt><dd>{report.jiraCounts.omittedComments}</dd></div>
      </dl>
      <details open>
        <summary>Omissions and limits</summary>
        <ul>{[...new Set([...report.omissions, ...report.diagnostics.map(item => item.message)])].map(reason => <li key={reason}>{reason}</li>)}</ul>
        {report.records.filter(record => record.omissions.length).map(record => <details key={record.sourceId}>
          <summary>{report.issueKeys[record.sourceId]}</summary>
          <ul>{record.omissions.map(({ field, reason }, index) => <li key={index}>{field ? `${field} · ` : ''}{reason}</li>)}</ul>
        </details>)}
      </details>
      {!active && <div className="inline-form">
        <label><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.currentTarget.checked)} disabled={busy} /> I accept the listed omissions.</label>
        <button className="action primary" disabled={busy || !accepted} onClick={() => apply()}>Import paused Jira history</button>
      </div>}
    </section>}
    {active && <p role="status">Jira import {active.state} · {active.checkpoint} of {active.total} issues processed</p>}
    <ErrorNotice error={applied.error} retry={applied.refresh} />
    {active?.state === 'completed' && Boolean(applied.data?.tickets.length) && <ul aria-label="Imported Jira tickets">
      {applied.data?.tickets.map(ticket => <li key={ticket.id}><a href={`#/work/${ticket.id}`}>{ticket.issueKey}</a></li>)}
    </ul>}
    {active && ['queued','applying'].includes(active.state) && <button className="action secondary" disabled={busy} onClick={() => apply(active)}>Resume Jira import</button>}
    <ErrorNotice error={jobs.error} retry={jobs.refresh} />
    {unfinished.length > 0 && <section>
      <h3>Unfinished Jira imports</h3>
      {unfinished.map(job =>
        <p key={job.id}>{job.checkpoint} of {job.total} issues processed · <button className="action secondary" disabled={busy}
          onClick={() => { clearReview(); void apply(job); }}>Resume Jira import</button></p>)}
    </section>}
    {lastCompleted && !active && !report && <button className="action secondary" disabled={busy} onClick={() => setActive(lastCompleted)}>
      View last completed Jira import
    </button>}
    {!report && !active && <Notice>Preview checks your files without saving them. Import saves tickets as paused history for workspace owners.</Notice>}
  </section>;
}
