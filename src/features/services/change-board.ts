import type { Principal } from '../../platform/types';
import { ApiError, id, now, requiredString } from '../../platform/http';
import { currentPrincipal } from '../work/identity';
import { serviceEvent, serviceSnapshot } from './history';
import { date, dto, getService, list, readable, strings, type RecordRow, type ServiceRecord } from './store';

type VoteChoice = 'approve' | 'reject';
interface BoardVote {
  personId: string;
  name: string;
  choice: VoteChoice;
  reason: string;
  at: string;
}
interface BoardMeeting {
  title: string;
  startsAt: string;
  quorum: number;
  voterIds: string[];
  changeIds: string[];
}
export interface BoardReview extends Omit<BoardMeeting, 'changeIds'> {
  meetingId: string;
  implementationRevision: number;
  votes: BoardVote[];
  minutes?: {
    outcome: 'approved' | 'rejected' | 'no-decision';
    at: string;
    decidingVoterIds: string[];
  };
}
interface Voter {
  user_id: string;
  name: string;
  roles_json: string;
}
const voterRoles = ['owner', 'approver'];
const ownerFence = `EXISTS(SELECT 1 FROM memberships m, json_each(m.roles_json) role
  WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND role.value='owner')`;
const voterFence = `NOT EXISTS(SELECT 1 FROM json_each(?) v WHERE NOT EXISTS(
  SELECT 1 FROM memberships m WHERE m.workspace_id=? AND m.active=1
    AND m.user_id=json_extract(v.value,'$.user_id') AND m.roles_json=json_extract(v.value,'$.roles_json')))`;

export function currentBoardReview(change: ServiceRecord): BoardReview | undefined {
  return (change.data.cabReviews as BoardReview[] | undefined)?.findLast(
    review => review.implementationRevision === change.data.implementationRevision,
  );
}
function pendingBoardChange(change: ServiceRecord) {
  return change.data.approvalPath === 'cab' && change.data.state === 'draft'
    && change.data.reviewState !== 'closed';
}
async function liveVoters(db: D1Database, p: Principal, voterIds: string[]) {
  const rows = await db.prepare(`SELECT m.user_id, m.roles_json, u.name FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.workspace_id=? AND m.active=1 AND m.user_id IN (SELECT value FROM json_each(?))`)
    .bind(p.workspaceId, JSON.stringify(voterIds)).all<Voter>();
  return rows.results.filter(voter => JSON.parse(voter.roles_json).some((role: string) => voterRoles.includes(role)));
}
function canVoteOn(p: Principal, change: ServiceRecord, voter: Voter) {
  const roles: Principal['roles'] = JSON.parse(voter.roles_json);
  return (change.ownerId !== voter.user_id || roles.includes('owner'))
    && readable({ ...p, userId: voter.user_id, roles }, change);
}

export async function scheduleBoardMeeting(db: D1Database, principal: Principal, input: Record<string, unknown>) {
  const p = await currentPrincipal(db, principal);
  if (!p.roles.includes('owner')) throw new ApiError(403, 'owner', 'Current owner required to schedule a board meeting');
  const requested = input.agenda;
  // One meeting plus an update and event per change fit within a D1 batch.
  if (!Array.isArray(requested) || !requested.length || requested.length > 40 ||
    requested.some(item => !item || typeof item.id !== 'string' || !Number.isSafeInteger(item.revision))) {
    throw new ApiError(400, 'board_agenda', 'Select between 1 and 40 pending changes for the agenda');
  }
  const changeIds = strings(requested.map(item => item.id), 'agenda');
  if (changeIds.length !== requested.length) throw new ApiError(400, 'board_agenda', 'Select each change once');
  const voterIds = strings(input.voterIds, 'eligible voters');
  const quorum = input.quorum;
  if (typeof quorum !== 'number' || !Number.isInteger(quorum) || quorum < 1 || quorum > voterIds.length) {
    throw new ApiError(400, 'board_quorum', 'Quorum must be between 1 and the number of eligible voters');
  }
  const meeting: BoardMeeting = {
    title: requiredString(input.title, 'meeting name', 120), startsAt: date(input.startsAt, 'meeting time'),
    quorum, voterIds, changeIds,
  };
  const voters = await liveVoters(db, p, voterIds);
  if (voters.length !== voterIds.length) {
    throw new ApiError(400, 'board_voters', 'Select current workspace owners or approvers');
  }
  const changes = await Promise.all(changeIds.map(changeId => getService(db, p, changeId, 'change')));
  for (const [index, change] of changes.entries()) {
    if (requested[index].revision !== change.revision) throw new ApiError(409, 'revision_conflict', 'Reload the agenda and review the current revisions');
    const review = currentBoardReview(change);
    if (!pendingBoardChange(change) || (review && review.minutes?.outcome !== 'no-decision')) {
      throw new ApiError(409, 'board_agenda', 'Select pending CAB changes that are available for a meeting');
    }
    if (voters.some(voter => !canVoteOn(p, change, voter))) {
      throw new ApiError(400, 'board_voters', 'Each voter must already be able to read and vote on every selected change');
    }
  }

  const at = now(), meetingId = id();
  const record = { id: meetingId, kind: 'change-board' as const, ownerId: p.userId, visibility: 'restricted', participants: voterIds, data: meeting };
  // Fence the whole agenda before writing anything. Every following write shares this transaction.
  const insert = db.prepare(`INSERT INTO svc_records SELECT ?,?,'change-board',?,'restricted',?,?,1,?,?
    WHERE ${ownerFence} AND ${voterFence} AND NOT EXISTS(
      SELECT 1 FROM json_each(?) a WHERE NOT EXISTS(SELECT 1 FROM svc_records c
        WHERE c.workspace_id=? AND c.kind='change' AND c.id=json_extract(a.value,'$.id')
          AND c.revision=json_extract(a.value,'$.revision')))`)
    .bind(meetingId, p.workspaceId, p.userId, JSON.stringify(voterIds), JSON.stringify(meeting), at, at,
      p.workspaceId, p.userId, JSON.stringify(voters.map(({ user_id, roles_json }) => ({ user_id, roles_json }))), p.workspaceId,
      JSON.stringify(requested.map(({ id, revision }) => ({ id, revision }))), p.workspaceId);
  const [saved] = await db.batch([insert, serviceEvent(db, p, record, {}, serviceSnapshot(record), 'board-meeting-scheduled', at),
    ...changes.flatMap(change => {
      const review: BoardReview = {
        meetingId, title: meeting.title, startsAt: meeting.startsAt, quorum, voterIds,
        implementationRevision: change.data.implementationRevision, votes: [],
      };
      const data = { ...change.data, cabReviews: [...(change.data.cabReviews || []), review] };
      return [
        db.prepare(`UPDATE svc_records SET data_json=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=? AND revision=?
          AND EXISTS(SELECT 1 FROM svc_records WHERE workspace_id=? AND id=? AND kind='change-board')`)
          .bind(JSON.stringify(data), at, p.workspaceId, change.id, change.revision, p.workspaceId, meetingId),
        serviceEvent(db, p, change, serviceSnapshot(change), serviceSnapshot({ ...change, data }), 'board-agenda-added', at),
      ];
    }),
  ]);
  if (saved.meta.changes !== 1) throw new ApiError(409, 'board_changed', 'The agenda or voter authority changed. Reload before scheduling');
  return { id: meetingId };
}

export async function listBoardMeetings(db: D1Database, principal: Principal) {
  const p = await currentPrincipal(db, principal);
  const meetings = await list(db, p, 'change-board');
  if (!meetings.length) return [];
  const changeIds = [...new Set(meetings.flatMap(record => (record.data as BoardMeeting).changeIds))];
  const rows = await db.prepare(`SELECT * FROM svc_records WHERE workspace_id=? AND kind='change'
    AND id IN (SELECT value FROM json_each(?))`).bind(p.workspaceId, JSON.stringify(changeIds)).all<RecordRow>();
  const visible = new Map(rows.results.map(dto).filter(change => readable(p, change)).map(change => [change.id, change]));
  const items = meetings.map(record => {
    const meeting = record.data as BoardMeeting;
    const agenda = meeting.changeIds.flatMap(changeId => {
      const change = visible.get(changeId);
      const review = (change?.data.cabReviews as BoardReview[] | undefined)?.find(item => item.meetingId === record.id);
      if (!change || !review) return [];
      const current = review.implementationRevision === change.data.implementationRevision && !['imported-review', 'privacy-review'].includes(change.data.state);
      return [{ id: change.id, title: change.data.title, implementationRevision: review.implementationRevision,
        outcome: current ? review.minutes?.outcome ?? 'pending' : 'superseded' }];
    });
    return { id: record.id, title: meeting.title, startsAt: meeting.startsAt, quorum: meeting.quorum, voterIds: meeting.voterIds, agenda };
  });
  return items.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
}

export async function voteOnBoardChange(db: D1Database, principal: Principal, changeId: string, input: Record<string, unknown>) {
  const p = await currentPrincipal(db, principal);
  const change = await getService(db, p, changeId, 'change');
  const review = currentBoardReview(change);
  if (input.revision !== change.revision) throw new ApiError(409, 'revision_conflict', 'Reload the current change revision');
  if (!review || review.meetingId !== input.meetingId || review.minutes || !pendingBoardChange(change)) {
    throw new ApiError(409, 'board_review', 'This meeting has no open vote on the current implementation');
  }
  const voters = (await liveVoters(db, p, review.voterIds)).filter(voter => canVoteOn(p, change, voter));
  const actor = voters.find(voter => voter.user_id === p.userId);
  if (!actor || !p.roles.some(role => voterRoles.includes(role))) throw new ApiError(403, 'board_voter', 'Current eligible board voter required');
  if (review.votes.some(vote => vote.personId === p.userId)) throw new ApiError(409, 'board_vote_exists', 'Your vote has already been recorded');
  const choice = input.choice;
  if (choice !== 'approve' && choice !== 'reject') throw new ApiError(400, 'board_choice', 'Choose approve or reject');
  const at = now();
  const vote: BoardVote = { personId: p.userId, name: actor.name, choice, reason: requiredString(input.reason, 'vote rationale'), at };
  const votes = [...review.votes, vote];
  const agreeingVotes = votes.filter(item => item.choice === choice && voters.some(voter => voter.user_id === item.personId));
  const uncast = voters.filter(voter => !votes.some(item => item.personId === voter.user_id)).length;
  const outcome = agreeingVotes.length >= review.quorum ? (choice === 'approve' ? 'approved' : 'rejected')
    : uncast === 0 ? 'no-decision' : undefined;
  const minutes: BoardReview['minutes'] = outcome ? { outcome, at, decidingVoterIds: outcome === 'no-decision' ? [] : agreeingVotes.map(item => item.personId) } : undefined;
  const updated: BoardReview = { ...review, votes, minutes };
  const data: ServiceRecord['data'] = { ...change.data, cabReviews: (change.data.cabReviews as BoardReview[]).map(item => item.meetingId === review.meetingId ? updated : item) };
  if (outcome === 'approved') {
    data.state = 'authorized';
    data.authorizations = [...(change.data.authorizations || []), {
      id: id(), approvalPath: 'cab', riskScore: change.data.riskScore?.score ?? null, actor: p.userId,
      implementationRevision: review.implementationRevision, meetingId: review.meetingId,
      reason: vote.reason, at, grantReferences: [],
    }];
  } else if (outcome === 'rejected') {
    data.state = 'rejected';
  }
  const [saved] = await db.batch([
    db.prepare(`UPDATE svc_records SET data_json=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?
      AND revision=? AND ${voterFence}`)
      .bind(JSON.stringify(data), at, p.workspaceId, change.id, change.revision,
        JSON.stringify(voters.map(({ user_id, roles_json }) => ({ user_id, roles_json }))), p.workspaceId),
    serviceEvent(db, p, change, serviceSnapshot(change), serviceSnapshot({ ...change, data }), outcome ? 'board-decision' : 'board-vote', at),
  ]);
  if (saved.meta.changes !== 1) throw new ApiError(409, 'board_changed', 'The change or voter authority changed. Reload before voting');
  return getService(db, p, change.id, 'change');
}
