import { departmentNotHrSql, workReadSql, workPrivateReplySql, workPrivateSql } from './department-spaces';
import { ApiError, id, now, requiredString } from '../../platform/http';
import type { Principal } from '../../platform/types';
import { currentPrincipal, currentWorkPrincipal } from './identity';
import { getWork, permit, type WorkContext, type WorkRecord } from './core';
import { normalCollaborationTicket, workReadable, workPrivateReadable, workReplyAllowed } from './scope';

const notErasedMember=(member:string)=>`NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=${member}.workspace_id AND e.person_id=${member}.user_id)`;
const currentMemberSql=`SELECT workspace_id,user_id,
  (SELECT json_group_array(value) FROM json_each(roles_json) WHERE value IN (SELECT value FROM json_each(?))) roles_json
  FROM memberships WHERE workspace_id=? AND user_id=? AND active=1`;
const normalTicketSql=`w.sensitivity='normal' AND ${departmentNotHrSql('w')}
  AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=w.workspace_id AND e.person_id IN(w.requester_id,w.beneficiary_id))`;
const mentionSenderSql=`${workReadSql()} AND ${workPrivateReplySql()} AND ${notErasedMember('m')}`;

async function collaborationTicket(ctx: WorkContext, workId: string) {
  const work = await getWork(ctx, workId);
  if (!normalCollaborationTicket(work)) throw new ApiError(403, 'collaboration_sensitive', 'New collaboration is available only on normal tickets');
  if (await ctx.env.DB.prepare('SELECT 1 FROM work_erasure WHERE workspace_id=? AND person_id IN (?,?)')
    .bind(ctx.principal.workspaceId, work.requester_id, work.beneficiary_id).first())
    throw new ApiError(409, 'erased', 'Erased tickets cannot start collaboration');
  return work;
}
export async function collaborationOwner(ctx: WorkContext, workId: string) {
  await currentWorkPrincipal(ctx); permit(ctx, ['owner']);
  return collaborationTicket(ctx,workId);
}
async function mentionWork(ctx: WorkContext, workId: string) {
  const work=await collaborationTicket(ctx,workId);
  if(!workReplyAllowed(ctx.principal,work,true))
    throw new ApiError(403,'ticket_reply','Current private-note authority is required');
  return work;
}
export function consent(input: Record<string, unknown>) {
  if (input.consent !== true) throw new ApiError(422, 'collaboration_consent', 'Confirm the selected recipient and exact content');
  return requiredString(input.reason, 'reason', 1000);
}
export function collaborationAudit(ctx: WorkContext, workId: string, action: string, detail: object) {
  return ctx.env.DB.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)')
    .bind(id(), ctx.principal.workspaceId, ctx.principal.userId, `work.collaboration.${action}`, workId, JSON.stringify(detail), now());
}
/** Commit-time membership, classification, revision and erasure fence, shared by all new mutations. */
function collaborationFence(ctx: WorkContext, work: WorkRecord, guard: string, authority: 'owner'|'mention') {
  const actor=authority==='mention' ? mentionSenderSql
    : "EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value='owner')";
  const {roles,workspaceId,userId}=ctx.principal;
  return ctx.env.DB.prepare(`WITH m AS (${currentMemberSql})
    INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN
    EXISTS(SELECT 1 FROM work_records w JOIN m ON m.workspace_id=w.workspace_id
      WHERE w.id=? AND w.revision=? AND ${normalTicketSql} AND ${actor})
    THEN 1 ELSE 0 END)`).bind(JSON.stringify(roles),workspaceId,userId,guard,work.id,work.revision);
}
export async function collaborationBatch(ctx: WorkContext, work: WorkRecord, statements: D1PreparedStatement[], authority:'owner'|'mention'='owner') {
  const guard=id();
  try { await ctx.env.DB.batch([collaborationFence(ctx,work,guard,authority),...statements,ctx.env.DB.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard)]); }
  catch(error) { if(/CHECK constraint failed/i.test(String(error))) throw new ApiError(409,'collaboration_changed','Ticket or collaboration authority changed; reload'); throw error; }
}
export async function collaborationReader(ctx: WorkContext, workId: string, userId: string, privateNote: boolean) {
  const member=await ctx.env.DB.prepare('SELECT roles_json FROM memberships WHERE workspace_id=? AND user_id=? AND active=1')
    .bind(ctx.principal.workspaceId,userId).first<{roles_json:string}>();
  const work=await getWork(ctx,workId);
  const roles: Principal['roles']=member?JSON.parse(member.roles_json):[];
  const recipient=member?await currentPrincipal(ctx.env.DB,{...ctx.principal,userId,roles}):null;
  if(!recipient || !workReadable(recipient,work) || (privateNote && !workPrivateReadable(recipient,work)) ||
    await ctx.env.DB.prepare('SELECT 1 FROM work_erasure WHERE workspace_id=? AND person_id=?').bind(ctx.principal.workspaceId,userId).first())
    throw new ApiError(422,'collaboration_reader','Choose an active colleague who already has the required ticket access');
  return member!;
}
const mentionReadersSql=`FROM work_records w JOIN memberships reader ON reader.workspace_id=w.workspace_id
  WHERE w.workspace_id=? AND w.id=? AND reader.active=1 AND ${notErasedMember('reader')}
    AND ${workReadSql('w','reader')} AND ${workPrivateSql('w','reader')}`;

export async function mentionReaders(ctx: WorkContext, workId: string) {
  const work=await mentionWork(ctx,workId);
  const {roles,workspaceId,userId}=ctx.principal;
  const {results}=await ctx.env.DB.prepare(`WITH m AS (${currentMemberSql})
    SELECT reader.user_id id,(SELECT name FROM users WHERE id=reader.user_id) name
    ${mentionReadersSql} AND w.revision=? AND ${normalTicketSql}
    AND EXISTS(SELECT 1 FROM m WHERE m.workspace_id=w.workspace_id AND ${mentionSenderSql})
    ORDER BY name,reader.user_id`).bind(JSON.stringify(roles),workspaceId,userId,workspaceId,workId,work.revision).all<{id:string;name:string}>();
  return {readers:results};
}
export async function collaborationState(ctx: WorkContext, workId: string) {
  const work=await collaborationOwner(ctx,workId),w=ctx.principal.workspaceId,db=ctx.env.DB;
  const members=(await db.prepare('SELECT m.user_id id,u.name,m.roles_json FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.active=1 AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=m.workspace_id AND e.person_id=m.user_id)').bind(w).all<{id:string;name:string;roles_json:string}>()).results;
  const readers=[];
  for(const member of members){const p=await currentPrincipal(db,{...ctx.principal,userId:member.id,roles:JSON.parse(member.roles_json)});if(workReadable(p,work))readers.push({...member,privateNote:workPrivateReadable(p,work)});}
  return { readers:readers.map(m=>({id:m.id,name:m.name,privateNote:m.privateNote})),
    watchers:(await db.prepare('SELECT w.user_id,u.name FROM work_watchers w JOIN users u ON u.id=w.user_id WHERE w.workspace_id=? AND w.work_id=?').bind(w,workId).all()).results,
    sides:(await db.prepare(`SELECT s.id,s.vendor_email,s.closed_at,s.created_at,c.name connection_name,
      CASE WHEN c.revision=s.connection_revision THEN json_extract(c.config_json,'$.from') ELSE NULL END sender
      FROM work_side_conversations s LEFT JOIN connections c ON c.workspace_id=s.workspace_id AND c.id=s.connection_id
      WHERE s.workspace_id=? AND s.work_id=? ORDER BY s.created_at`).bind(w,workId).all()).results,
    deliveries:(await db.prepare('SELECT id,conversation_id,state,error,created_at FROM work_side_deliveries WHERE workspace_id=? AND work_id=? ORDER BY created_at').bind(w,workId).all()).results };
}
export async function saveWatcher(ctx: WorkContext, workId: string, input: Record<string,unknown>) {
  const work=await collaborationOwner(ctx,workId),userId=requiredString(input.userId,'userId'),reason=consent(input);
  const member=await collaborationReader(ctx,workId,userId,false),w=ctx.principal.workspaceId;
  const guard=id();
  await collaborationBatch(ctx,work,[ctx.env.DB.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=? AND active=1 AND roles_json=? AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=memberships.workspace_id AND e.person_id=memberships.user_id)) THEN 1 ELSE 0 END)`).bind(guard,w,userId,member.roles_json),ctx.env.DB.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM work_records w JOIN memberships m ON m.workspace_id=w.workspace_id WHERE w.workspace_id=? AND w.id=? AND m.user_id=? AND m.active=1 AND ${workReadSql()}) THEN 1 ELSE 0 END)`).bind(guard+':department',w,workId,userId),
    ctx.env.DB.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard+':department'),
    input.remove===true?ctx.env.DB.prepare('DELETE FROM work_watchers WHERE workspace_id=? AND work_id=? AND user_id=?').bind(w,workId,userId):
      ctx.env.DB.prepare('INSERT OR IGNORE INTO work_watchers VALUES(?,?,?,?,?)').bind(w,workId,userId,ctx.principal.userId,now()),
    collaborationAudit(ctx,workId,input.remove===true?'watch_removed':'watch_added',{recipientId:userId,reason}),ctx.env.DB.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard)]);
  return {state:input.remove===true?'removed':'watching'};
}
export async function mentionNote(ctx: WorkContext, workId: string, input: Record<string,unknown>) {
  const work=await mentionWork(ctx,workId),reason=consent(input),body=requiredString(input.body,'body',50000),key=requiredString(input.sourceMessageId,'sourceMessageId');
  if(!Array.isArray(input.mentions)||input.mentions.length<1||input.mentions.length>20||input.mentions.some(x=>typeof x!=='string')) throw new ApiError(422,'mentions','Choose one to twenty colleagues');
  const mentions=[...new Set(input.mentions as string[])].sort(),w=ctx.principal.workspaceId,db=ctx.env.DB;
  const eligible=await db.prepare(`SELECT reader.user_id ${mentionReadersSql} AND reader.user_id IN (${mentions.map(()=>'?').join(',')})`)
    .bind(w,workId,...mentions).all();
  if(eligible.results.length!==mentions.length)
    throw new ApiError(422,'collaboration_reader','Choose an active colleague who already has the required ticket access');
  const source=`mention:${key}`;
  async function replay() {
    const prior=await db.prepare('SELECT id,body,author_id,visibility FROM work_messages WHERE workspace_id=? AND work_id=? AND source_key=?')
      .bind(w,workId,source).first<{id:string;body:string;author_id:string;visibility:string}>();
    if(!prior)return;
    const recipients=(await db.prepare("SELECT recipient_id FROM work_collaboration_notices WHERE workspace_id=? AND message_id=? AND kind='mention' ORDER BY recipient_id").bind(w,prior.id).all<{recipient_id:string}>()).results.map(x=>x.recipient_id);
    if(prior.visibility!=='private'||prior.body!==body||prior.author_id!==ctx.principal.userId||JSON.stringify(recipients)!==JSON.stringify(mentions))
      throw new ApiError(409,'idempotency_conflict','Note identity already used');
    return {id:prior.id,visibility:prior.visibility,body:prior.body};
  }
  const prior=await replay();
  if(prior)return prior;
  const messageId=id(),at=now(),guards=mentions.map(()=>id());
  try {
    await collaborationBatch(ctx,work,[
      ...mentions.map((userId,i)=>db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN
        EXISTS(SELECT 1 ${mentionReadersSql} AND reader.user_id=?) THEN 1 ELSE 0 END)`).bind(guards[i],w,workId,userId)),
      db.prepare("INSERT INTO work_messages VALUES(?,?,?,?,'private',?,?,?)").bind(messageId,w,workId,ctx.principal.userId,body,source,at),
      ...mentions.map(userId=>db.prepare("INSERT INTO work_collaboration_notices VALUES(?,?,?,?,?,'mention',?,NULL)").bind(id(),w,workId,messageId,userId,at)),
      collaborationAudit(ctx,workId,'mentioned',{messageId,recipientIds:mentions,reason}),
      ...guards.map(g=>db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(g)),
    ],'mention');
  } catch(error) {
    if(/UNIQUE constraint failed: work_messages\.workspace_id, work_messages\.work_id, work_messages\.source_key/i.test(String(error))) {
      const concurrent=await replay();
      if(concurrent)return concurrent;
    }
    throw error;
  }
  return {id:messageId,visibility:'private',body};
}
/** No body or title is carried in notifications. Re-evaluate current rights at every inbox read. */
export async function collaborationInbox(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  const {roles,workspaceId,userId}=ctx.principal;
  const {results}=await ctx.env.DB.prepare(`WITH m AS (${currentMemberSql})
    SELECT n.id,n.work_id,n.message_id,n.kind,n.created_at,n.read_at
    FROM work_collaboration_notices n JOIN m ON m.workspace_id=n.workspace_id AND m.user_id=n.recipient_id
    JOIN work_records w ON w.workspace_id=n.workspace_id AND w.id=n.work_id
    WHERE ${notErasedMember('m')} AND ${workReadSql()} AND (
      n.kind='mention' AND ${workPrivateSql()} OR
      n.kind='watch' AND EXISTS(SELECT 1 FROM work_watchers s WHERE s.workspace_id=n.workspace_id AND s.work_id=n.work_id AND s.user_id=n.recipient_id)
    ) ORDER BY n.created_at DESC,n.id DESC LIMIT 100`)
    .bind(JSON.stringify(roles),workspaceId,userId).all<{id:string;work_id:string;message_id:string;kind:string;created_at:string;read_at:string|null}>();
  return {items:results};
}
