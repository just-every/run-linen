import { useEffect, useRef, useState, type FormEvent } from 'react';
import { request } from './api';
import { ErrorNotice } from './primitives';
import { useRemote, useSession } from './state';

const path = '/adoption/jira-imports';
type JiraInput = { account: string; timezone: string; files: { name: string; format: 'tickets-csv'; base64: string }[] };
type JiraReview = {
  fingerprint: string;
  counts: { input: number; duplicates: number; effects: number };
  records: { omissions: { field?: string; reason: string }[] }[];
};
type JiraJob = { id: string; state: string; checkpoint: number; total: number; erasedRecords?: number };

async function fileBytes(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}

export function JiraImport({ jobId }: { jobId?: string }) {
  return (
    <section className="history" aria-label="Jira Service Management import">
      <h2>Import from Jira Service Management Cloud</h2>
      {jobId ? <JiraProgress id={jobId} /> : <JiraReviewForm />}
    </section>
  );
}

function JiraReviewForm() {
  const { session } = useSession();
  const [review, setReview] = useState<{ result: JiraReview; input: JiraInput; operationKey: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  async function reviewFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setReview(null);
    setError(null);
    setPending(true);
    try {
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0 || file.size > 1024 * 1024) {
        throw new Error('Choose a Jira CSV file of at most 1 MiB.');
      }
      const input: JiraInput = {
        account: String(form.get('account')).trim().toLowerCase(),
        timezone: String(form.get('timezone')).trim(),
        files: [{ name: file.name, format: 'tickets-csv', base64: await fileBytes(file) }],
      };
      const result = await request<JiraReview>(`${path}/dry-run`, { method: 'POST', csrf: session.csrfToken, body: { input } });
      setReview({ result, input, operationKey: crypto.randomUUID() });
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  }

  async function saveReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review || !new FormData(event.currentTarget).has('accept')) return;
    setError(null);
    setPending(true);
    try {
      const { input, result, operationKey } = review;
      const job = await request<JiraJob>(path, {
        method: 'POST', csrf: session.csrfToken,
        body: { input, reviewedFingerprint: result.fingerprint, acceptOmissions: true, operationKey },
      });
      location.hash = `/imports?jiraJob=${encodeURIComponent(job.id)}`;
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  }

  const omissions = new Map(review?.result.records.flatMap(record => record.omissions)
    .map(({ field, reason }) => [JSON.stringify([field, reason]), { field, reason }]));
  return (
    <>
      <form className="inline-form" onSubmit={reviewFile} onChange={() => { setReview(null); setError(null); }}>
        <p>Choose Jira’s all-fields CSV in English. Export up to 100 issues per file.</p>
        <label>Jira site slug<input name="account" placeholder="your-jira-site" maxLength={80} required disabled={pending} /></label>
        <label>Export timezone<input name="timezone" defaultValue="UTC" maxLength={6} required disabled={pending} />
          <small>Use UTC or the fixed offset used for the whole export, such as -05:00.</small>
        </label>
        <label>Jira CSV<input name="file" type="file" accept=".csv,text/csv" required disabled={pending} /></label>
        <button className="action primary" disabled={pending}>Review Jira CSV</button>
      </form>
      <ErrorNotice error={error} />
      {review && (
        <form className="inline-form" onSubmit={saveReview}>
          <h3>Review before importing</h3>
          <p role="status">{review.result.counts.effects} tickets from {review.result.counts.input} rows. Duplicate rows in this file: {review.result.counts.duplicates}.</p>
          <p>Tickets arrive paused and restricted to owners. Linen keeps the original CSV under the workspace’s retention and erasure rules.</p>
          <details>
            <summary>What stays out of Linen’s ticket fields</summary>
            <ul>{[...omissions].map(([key, { field, reason }]) => (
              <li key={key}>{field && <><strong>{field}</strong>{' — '}</>}{reason}</li>
            ))}</ul>
          </details>
          <label><input name="accept" type="checkbox" required disabled={pending} /> I accept the listed omissions</label>
          <button className="action primary" disabled={pending}>Save reviewed import</button>
        </form>
      )}
    </>
  );
}

function JiraProgress({ id }: { id: string }) {
  const { session } = useSession();
  const jobPath = `${path}/${encodeURIComponent(id)}`;
  const remote = useRemote<JiraJob>(jobPath);
  const [progress, setProgress] = useState<JiraJob>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => run.current?.abort(), []);
  const job = progress ?? remote.data;
  async function resume(start: JiraJob) {
    const controller = new AbortController();
    run.current = controller;
    setError(null);
    setPending(true);
    try {
      let current = start;
      while (current.checkpoint < current.total && ['queued', 'applying', 'failed'].includes(current.state)) {
        const next = await request<JiraJob>(`${jobPath}/resume`, { method: 'POST', csrf: session.csrfToken, body: {}, signal: controller.signal });
        setProgress(next);
        if (next.checkpoint <= current.checkpoint && next.state !== 'completed') {
          throw new Error('The import did not advance. Try continuing from the last saved row.');
        }
        current = next;
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <ErrorNotice error={error ?? remote.error} retry={remote.error ? remote.refresh : undefined} />
      {remote.loading && <p role="status">Opening the Jira import…</p>}
      {job && (
        <>
          <p role="status">{job.state === 'completed' ? 'Jira import complete. ' : ''}{job.checkpoint} of {job.total} tickets reviewed and applied or already present.</p>
          {['queued', 'applying', 'failed'].includes(job.state) && (
            <button className="action primary" disabled={pending} onClick={() => void resume(job)}>
              {pending ? 'Importing tickets…' : job.checkpoint ? 'Continue Jira import' : 'Import reviewed tickets'}
            </button>
          )}
          {['undone', 'rolled_back', 'undoing', 'rolling_back'].includes(job.state) && <p>This import has been reversed or is being reversed.</p>}
          {job.state === 'completed' && <p><a href="#/work">Open Requests</a></p>}
          <p><a href={`/api/v1${jobPath}/artifacts/0`} download>Download original Jira CSV</a></p>
        </>
      )}
      <p><a href="#/imports">Review another Jira CSV</a></p>
    </>
  );
}
