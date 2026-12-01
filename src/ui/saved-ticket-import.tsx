import { useState, type FormEvent } from 'react';
import { useMutation, useRemote } from './state';
import { ErrorNotice } from './primitives';
import { freshservice, ticketSources, SourceFiles, sourceInput, type ImportSource } from './saved-import-files';
import { SavedImportProgress } from './saved-import-progress';

interface Review {
  fingerprint: string;
  counts: { input: number; effects: number; duplicates: number; rejected: number; attachments?: number };
  diagnostics: { message: string }[];
  records: { sourceId: string; rejection?: string; omissions: { field?: string; reason: string }[];
    attachments?: { name: string; visibility: string; sha256: string }[] }[];
}
interface SavedJob { id: string; state: string; checkpoint: number; total: number; account: string }
const jobLink = (source: ImportSource, id: string) => '#/imports?' + new URLSearchParams({ source: source.id, job: id });

export function SavedTicketImport({ parameters }: { parameters: URLSearchParams }) {
  const [selected, setSelected] = useState(freshservice.id);
  const jobId = parameters.get('job');
  const source = ticketSources.find(item => item.id === (jobId ? parameters.get('source') : selected)) ?? freshservice;
  return <section className="history" aria-label="Import saved tickets">
    <h2>Import saved tickets</h2>
    {jobId ? <SavedImportProgress key={source.id + jobId} path={source.path} label={source.label} id={jobId} /> : <>
      <label>Source desk<select value={source.id} onChange={e => setSelected(e.target.value)}>
        {ticketSources.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
      </select></label>
      <SavedTicketReview key={source.id} source={source} />
    </>}
  </section>;
}

function SavedTicketReview({ source }: { source: ImportSource }) {
  const action = useMutation();
  const jobs = useRemote<{ jobs: SavedJob[] }>(source.path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [accepted, setAccepted] = useState(false);
  const [review, setReview] = useState<{ report: Review; input: Awaited<ReturnType<typeof sourceInput>>; operationKey: string }>();
  function invalidate() {
    setReview(undefined); setAccepted(false); setError(null); action.clearError();
  }
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    invalidate();
    setBusy(true);
    try {
      const input = await sourceInput(source, data);
      const report = await action.mutate<Review>(source.path + '/dry-run', { input });
      if (report) setReview({ report, input, operationKey: crypto.randomUUID() });
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!accepted || !review) return;
    const job = await action.mutate<SavedJob>(source.path, {
      input: review.input, operationKey: review.operationKey, reviewedFingerprint: review.report.fingerprint, acceptOmissions: true,
    });
    if (job) location.hash = jobLink(source, job.id);
  }
  const disabled = busy || action.pending;
  return <>
    <form className="inline-form" onSubmit={preview} onChange={invalidate}>
      <fieldset disabled={disabled}>
        <legend>{source.label} export</legend>
        <p>{source.instructions} Supply up to 100 tickets and 1 MiB per review.</p>
        <label>Source account slug<input name="account" required maxLength={80} pattern="[a-z0-9][a-z0-9\-]*" placeholder="your-company" /></label>
        {source.id === 'servicedesk-plus' && <label><input type="checkbox" name="utc" required /> This export uses UTC</label>}
        <SourceFiles source={source} invalidate={invalidate} />
        <button className="action secondary">Preview files</button>
      </fieldset>
    </form>
    <ErrorNotice error={error ?? action.error} />
    {review && <div className="inline-form">
      <h3>Review {source.label} history</h3>
      <p role="status">{review.report.counts.input} source rows · {review.report.counts.effects} ticket records · {review.report.counts.rejected} rejected</p>
      <p>Tickets arrive paused with restricted visibility. Original files remain available to the importing owner.</p>
      {review.report.diagnostics.map((item, i) => <p key={i}>{item.message}</p>)}
      {review.report.records.map(row => <details key={row.sourceId}>
        <summary>Source record {row.sourceId}{row.rejection && ' · rejected'}</summary>
        {row.rejection && <p>{row.rejection}</p>}
        <ul>{row.omissions.map((item, i) => <li key={i}>{item.field && <strong>{item.field} · </strong>}{item.reason}</li>)}</ul>
        {row.attachments?.map(file => <p key={file.sha256 + file.name}>{file.name} · {file.visibility} · SHA-256 <code style={{ overflowWrap: 'anywhere' }}>{file.sha256}</code></p>)}
      </details>)}
      <label><input type="checkbox" checked={accepted} disabled={disabled} onChange={e => setAccepted(e.target.checked)} /> I accept these omissions</label>
      <button className="action primary" disabled={disabled || !accepted || !review.report.counts.effects} onClick={save}>Save reviewed {source.label} import</button>
    </div>}
    <ErrorNotice error={jobs.error} retry={jobs.refresh}/>
    {Boolean(jobs.data?.jobs.length) && <details><summary>Your {source.label} imports</summary>
      <ul>{jobs.data?.jobs.map(job => <li key={job.id}><a href={jobLink(source, job.id)}>{job.account} · {job.state} · {job.checkpoint} of {job.total}</a></li>)}</ul>
    </details>}
  </>;
}
