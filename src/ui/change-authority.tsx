import { useRemote, useSession } from './state';
import { ActionForm, type Field } from './forms';
import { ErrorNotice, Notice } from './primitives';
import { date, humanize, text, type RecordValue } from './api';
import type { BoardReview } from '../features/services/change-board';
import type { DomainRecord } from './decisions';

function BoardAuthority({ record, refresh }: { record: DomainRecord; refresh: () => void }) {
  const { session } = useSession();
  const reviews = record.data.cabReviews as BoardReview[];
  const active = reviews.findLast(review => review.implementationRevision === record.data.implementationRevision);
  const userId = session.principal.userId;
  return <section aria-label="Board votes and minutes">
    <h3>Board votes and minutes</h3>
    {record.data.approvalPath === 'cab' && !active &&
      <Notice>Ask the owner to put the current implementation revision on a board agenda.</Notice>}
    {reviews.map(review => {
      const current = review === active && !['imported-review', 'privacy-review'].includes(record.data.state);
      const canVote = current && !review.minutes && record.data.state === 'draft'
        && review.voterIds.includes(userId) && !review.votes.some(vote => vote.personId === userId)
        && session.principal.roles.some(role => role === 'owner' || role === 'approver');
      return <article className="connection-record" key={review.meetingId} aria-label={review.title}>
        <h4>{review.title}</h4>
        <p>{date(review.startsAt)} · Revision {review.implementationRevision}{current ? '' : ' (superseded)'} · Quorum {review.quorum}</p>
        {review.minutes ? <p><strong>Minutes</strong> · {humanize(review.minutes.outcome)} · {date(review.minutes.at)}</p>
          : <p>{current ? 'Board decision pending' : 'The board review is no longer current'}</p>}
        {review.votes.length > 0 && <ul>{review.votes.map(vote => <li key={vote.personId}>
          <strong>{vote.name}</strong> · {humanize(vote.choice)} · {date(vote.at)}<p>{vote.reason}</p>
        </li>)}</ul>}
        {canVote && <ActionForm title="Cast a board vote" submit="Record vote" path={`/changes/${record.id}/board-votes`}
          defaults={{ meetingId: review.meetingId, revision: record.revision }} onSaved={refresh} fields={[
            { name: 'choice', label: 'Vote', type: 'select', required: true, options: [
              { value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Reject' },
            ] },
            { name: 'reason', label: 'Vote rationale', type: 'textarea', required: true },
          ]} />}
      </article>;
    })}
  </section>;
}
export function ChangeAuthority({ record, refresh }: { record: DomainRecord; refresh: () => void }) {
  const { session } = useSession();
  const standard = record.data.changeType === 'standard';
  const reviews = record.data.cabReviews as BoardReview[] | undefined;
  const board = !!reviews?.length && record.data.approvalPath === 'cab';
  const boardApproved = board && record.data.state === 'authorized' && reviews?.some(review =>
    review.implementationRevision === record.data.implementationRevision && review.minutes?.outcome === 'approved');
  const bind = standard || board;
  const permitted = (!board || boardApproved) && session.principal.roles.some(role =>
    (bind ? ['owner', 'operator'] : ['owner', 'approver']).includes(role));
  const grants = useRemote<RecordValue[]>(permitted ? '/grants' : null);
  const boardHistory = reviews?.length ? <BoardAuthority record={record} refresh={refresh} /> : null;
  if (!permitted) return boardHistory;
  if (standard && record.data.catalogApprovalStatus === 'unavailable') return <Notice>The recorded template approval is unavailable or withdrawn. Ask the owner to review it, or amend this change for a fresh decision.</Notice>;
  const fields: Field[] = [...(!bind ? [{ name: 'reason', label: 'Decision and scope', type: 'textarea' as const, required: true }] : []),
    ...['canary', 'rollout', 'compensate'].map(phase => ({
      name: phase, label: `Existing ${phase === 'compensate' ? 'backout' : phase} grant`, type: 'select' as const, required: phase === 'canary',
      options: grants.data?.filter(g => g.action === `deployment.${phase}` && !g.revoked_at)
        .map(g => ({ value: text(g.id), label: `${text(g.target)} · ${text(g.beneficiary_id)} · version ${text(g.version)}` })),
    }))];
  return <>{boardHistory}
    <Notice>{standard ? 'CAB is skipped under the recorded catalog preapproval. Bind existing execution grants to continue. Linen checks their live scope at every effect.'
      : board ? 'The board approved this implementation revision. Bind existing execution grants before running it.'
      : record.data.emergency ? 'ECAB path. A current owner or independent approver records the emergency decision and reason. Execution grants remain separate.'
      : record.data.approvalPath === 'change-manager' ? 'Change-manager path (low risk). An independent owner or approver records the decision. Execution grants remain separate.'
      : 'CAB path. Put this change on an agenda from the Changes page to collect board votes.'}</Notice>
    <ErrorNotice error={grants.error} />
    <ActionForm title={bind ? 'Bind existing execution grants' : record.data.emergency ? 'Record ECAB decision' : 'Record current change authority'}
      path={`/changes/${record.id}/${bind ? 'grants' : 'authorize'}`} defaults={{ revision: record.revision }} fields={fields} onOpen={grants.refresh}
      transform={values => ({ revision: values.revision, ...(!bind ? { reason: values.reason } : {}), grantReferences: ['canary', 'rollout', 'compensate'].flatMap(phase => {
        const grant = grants.data?.find(g => g.id === values[phase]);
        return grant ? [{ id: grant.id, version: grant.version, phase }] : [];
      }) })} onSaved={refresh} />
  </>;
}
