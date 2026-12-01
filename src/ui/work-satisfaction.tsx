import type { FormEvent } from 'react';
import { ErrorNotice } from './primitives';
import { useMutation } from './state';

export function WorkSatisfaction({ workId, responded, onChanged }: {
  workId: string; responded: boolean; onChanged: () => void;
}) {
  const mutation = useMutation();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (await mutation.mutate(`/work/${encodeURIComponent(workId)}/satisfaction`, body)) onChanged();
  }
  return <section className="work-controls" aria-label="Satisfaction survey">
    <h3>Satisfaction survey</h3>
    {responded ? <p role="status">Thank you for your feedback.</p> :
      <form className="inline-form" onSubmit={submit}>
        <label>How satisfied were you with the help you received?
          <select name="rating" required defaultValue="">
            <option value="">Choose a response</option>
            <option value="satisfied">Satisfied</option>
            <option value="dissatisfied">Dissatisfied</option>
          </select>
        </label>
        <label>Comment (optional)
          <textarea name="comment" rows={3} maxLength={2000} />
        </label>
        <p>Your feedback is visible to service desk report readers.</p>
        <ErrorNotice error={mutation.error} />
        <div className="button-row">
          <button className="action primary" disabled={mutation.pending}>
            {mutation.pending ? 'Sending…' : 'Send feedback'}
          </button>
        </div>
      </form>}
  </section>;
}
