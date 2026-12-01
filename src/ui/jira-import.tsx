import { useState, type FormEvent } from 'react';
import { savedFile } from './saved-import-files';
import { SavedImportProgress } from './saved-import-progress';
import { request } from './api';
import { ErrorNotice } from './primitives';
import { useSession } from './state';

const path = '/adoption/jira-imports';
type JiraInput = { account: string; timezone: string; files: { name: string; format: 'tickets-csv'; base64: string }[] };
type JiraReview = {
  fingerprint: string;
  counts: { input: number; duplicates: number; effects: number };
  records: { omissions: { field?: string; reason: string }[] }[];
};
type JiraJob = { id: string; state: string; checkpoint: number; total: number; erasedRecords?: number };

export function JiraImport({ jobId }: { jobId?: string }) {
  return (
    <section className="history" aria-label="Jira Service Management import">
      <h2>Import from Jira Service Management Cloud</h2>
      {jobId ? <SavedImportProgress id={jobId} path={path} label="Jira" jiraCsv /> : <JiraReviewForm />}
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
        files: [{ ...await savedFile(file), format: 'tickets-csv' }],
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
