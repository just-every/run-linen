import { useEffect, useRef, useState } from 'react';
import { request } from './api';
import { ErrorNotice } from './primitives';
import { useRemote, useSession } from './state';

type ImportJob = { id: string; state: string; checkpoint: number; total: number; erasedRecords?: number };

function SavedResults({ jobPath, completed }: { jobPath: string; completed: boolean }) {
  const originals = useRemote<{ artifacts: {name: string; status: string}[] }>(jobPath + '/artifacts');
  const history = useRemote<{ records: {sourceId: string; targetKind: string; targetId: string; reversed: boolean}[] }>(completed ? jobPath + '/history' : null);
  return <>
    <ErrorNotice error={originals.error ?? history.error} />
    <ul aria-label="Source files">{originals.data?.artifacts.map((file, i) => <li key={i}>
      {file.status === 'retained' ? <a href={`/api/v1${jobPath}/artifacts/${i}`} download>{file.name}</a> : file.name + ' · ' + file.status}
    </li>)}</ul>
    {completed && <ul aria-label="Imported tickets">{history.data?.records.filter(row => row.targetKind === 'work' && !row.reversed)
      .map(row => <li key={row.targetId}><a href={'#/work/' + encodeURIComponent(row.targetId)}>Open source ticket {row.sourceId}</a></li>)}</ul>}
  </>;
}

export function SavedImportProgress({ id, path, label, jiraCsv = false }: { id: string; path: string; label: string; jiraCsv?: boolean }) {
  const { session } = useSession();
  const jobPath = `${path}/${encodeURIComponent(id)}`;
  const remote = useRemote<ImportJob>(jobPath);
  const [progress, setProgress] = useState<ImportJob>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => run.current?.abort(), []);
  const job = progress ?? remote.data;
  async function resume(start: ImportJob) {
    const controller = new AbortController();
    run.current = controller;
    setError(null);
    setPending(true);
    try {
      let current = start;
      while (current.checkpoint < current.total && ['queued', 'applying', 'failed'].includes(current.state)) {
        const next = await request<ImportJob>(`${jobPath}/resume`, { method: 'POST', csrf: session.csrfToken, body: {}, signal: controller.signal });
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
      {remote.loading && <p role="status">Opening the {label} import…</p>}
      {job && (
        <>
          <p role="status">{job.state === 'completed' ? `${label} import complete. ` : ''}{job.checkpoint} of {job.total} tickets reviewed and applied or already present.</p>
          {['queued', 'applying', 'failed'].includes(job.state) && (
            <button className="action primary" disabled={pending} onClick={() => void resume(job)}>
              {pending ? 'Importing tickets…' : job.checkpoint ? `Continue ${label} import` : 'Import reviewed tickets'}
            </button>
          )}
          {['undone', 'rolled_back', 'undoing', 'rolling_back'].includes(job.state) && <p>This import has been reversed or is being reversed.</p>}
          {job.state === 'completed' && <p><a href="#/work">Open Requests</a></p>}
          {jiraCsv ? <p><a href={`/api/v1${jobPath}/artifacts/0`} download>Download original Jira CSV</a></p> :
            <SavedResults jobPath={jobPath} completed={job.state === 'completed'} />}
        </>
      )}
      <p><a href="#/imports">{jiraCsv ? 'Review another Jira CSV' : 'Return to saved imports'}</a></p>
    </>
  );
}
