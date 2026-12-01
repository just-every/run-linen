import { date, humanize, text } from './api';
import type { DomainRecord } from './decisions';
import { ActionForm, type Field } from './forms';
import { ErrorNotice, Loading } from './primitives';
import { useRemote, useSession } from './state';

interface Meeting {
  id: string;
  title: string;
  startsAt: string;
  quorum: number;
  voterIds: string[];
  agenda: { id: string; title: string; implementationRevision: number; outcome: string }[];
}
export function ChangeBoard() {
  const { session } = useSession();
  const owner = session.principal.roles.includes('owner');
  const meetings = useRemote<{ items: Meeting[] }>('/change-board');
  const changes = useRemote<{ items: DomainRecord[] }>(owner ? '/changes' : null);
  const members = useRemote<{ id: string; name: string; active: number; roles_json: string }[]>(owner ? '/members' : null);
  const memberNames = new Map(members.data?.map(member => [member.id, member.name]));
  const pending = changes.data?.items.filter(change => {
    const data = change.data;
    const review = data.cabReviews?.findLast((item: { implementationRevision: number }) =>
      item.implementationRevision === data.implementationRevision);
    return data.approvalPath === 'cab' && data.state === 'draft' && data.reviewState !== 'closed'
      && (!review || review.minutes?.outcome === 'no-decision');
  }) ?? [];
  const fields: Field[] = [
    { name: 'title', label: 'Meeting name', required: true },
    { name: 'startsAt', label: 'Meeting starts', type: 'datetime-local', required: true },
    { name: 'voterIds', label: 'Eligible voters', type: 'checkboxes', required: true,
      hint: 'Select workspace owners or approvers who can already read every change on the agenda.',
      options: members.data?.filter(member => member.active && JSON.parse(member.roles_json).some(
        (role: string) => role === 'owner' || role === 'approver')).map(member => ({ value: member.id, label: member.name })) },
    { name: 'quorum', label: 'Quorum', type: 'number', required: true, hint: 'Number of matching votes needed to decide each change.' },
    { name: 'changeIds', label: 'Pending changes for the agenda', type: 'checkboxes', required: true,
      options: pending.map(change => ({ value: change.id, label: text(change.data.title) })) },
  ];
  if (!owner && !meetings.data?.items.length && !meetings.error) return null;
  return <section className="connection-record" aria-label="Change advisory board">
    <h2>Change advisory board</h2>
    <ErrorNotice error={meetings.error || changes.error || members.error} retry={() => {
      meetings.refresh(); changes.refresh(); members.refresh();
    }} />
    {owner && changes.data && members.data && (pending.length ? <ActionForm
      title="Schedule a board meeting" path="/change-board" fields={fields} submit="Schedule meeting"
      explanation="Eligible voters can cast votes once the meeting is scheduled." savedNotice="Meeting scheduled."
      transform={({ changeIds, ...values }) => ({
        ...values, agenda: pending.filter(change => Array.isArray(changeIds) && changeIds.includes(change.id))
          .map(change => ({ id: change.id, revision: change.revision })),
      })}
      onSaved={() => { meetings.refresh(); changes.refresh(); }}
    /> : <p>No pending CAB changes are available for a meeting.</p>)}
    {meetings.loading && <Loading />}
    {meetings.data?.items.map(meeting => <article key={meeting.id} aria-label={meeting.title} className="connection-record">
      <h3>{meeting.title}</h3>
      <p>{date(meeting.startsAt)} · Quorum {meeting.quorum}</p>
      {owner && members.data && <p>Eligible voters · {meeting.voterIds.map(id => memberNames.get(id) ?? 'Former member').join(', ')}</p>}
      <h4>Agenda</h4>
      <ul>{meeting.agenda.map(change => <li key={change.id}>
        <a href={`#/changes/${change.id}`}>{change.title}</a> · Revision {change.implementationRevision} · {humanize(change.outcome)}
      </li>)}</ul>
    </article>)}
  </section>;
}
