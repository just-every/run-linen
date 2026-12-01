import { prepareHistoryErasure } from '../history/erasure';
import { eraseLifecycleTaskStatements, lifecycleReminderWork } from './lifecycle-task-privacy';
import { eraseCollaborationPerson } from './collaboration-privacy';
import { eraseApplicationSnapshots } from './application-privacy';
import { privacyPeople, privacyBindingFence, type PrivacyPerson } from './person-privacy';
import { eraseKnowledgeDraftPerson } from './knowledge-draft-privacy';
import { hashToken } from "../../platform/crypto";
import { ApiError, id, now } from "../../platform/http";
import { currentWorkPrincipal } from "./identity";
import { permit, type WorkContext } from "./core";
/** Erase the current reviewed pair only; corrections do not join people's histories. */
export async function erasePerson(ctx: WorkContext, input: {personId:string;revision:number;reason:string}) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner','hr']);
  const people=await privacyPeople(ctx,input.personId),aliases=new Set([input.personId]);
  const db=ctx.env.DB,w=ctx.principal.workspaceId;
  for(const person of people) {
    aliases.add(person.id);
    if(person.member_id && person.binding_id)aliases.add(person.member_id);
  }
  if(!ctx.principal.roles.includes('owner'))for(const value of aliases) {
    if(await db.prepare("SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=? AND m.user_id=? AND r.value='owner'").bind(w,value).first())
      throw new ApiError(403,'owner_erasure','Owner identity erasure requires current owner');
  }
  // Check the caller's revision before cleaning any linked record.
  const result=await eraseSinglePerson(ctx,input,people,[...aliases]);
  const failed=new Set(result.unresolvedBlobKeys);
  for(const value of aliases) {
    if(value===input.personId)continue;
    const person=await db.prepare('SELECT revision FROM work_people WHERE workspace_id=? AND id=?').bind(w,value).first<{revision:number}>();
    const member=await db.prepare('SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=?').bind(w,value).first();
    if(!person&&!member)continue; // Adoption handles already-removed platform identities.
    const linked=await eraseSinglePerson(ctx,{...input,personId:value,revision:person?.revision||0});
    for(const key of linked.unresolvedBlobKeys)failed.add(key);
  }
  return {...result,unresolvedBlobKeys:[...failed],state:failed.size?'content_erased_blob_cleanup_pending':'erased'};
}

/** Removes personal content and bytes while retaining anonymized work, operation and audit identities. */
async function eraseSinglePerson(
  ctx: WorkContext,
  input: { personId: string; revision: number; reason: string },
  people: PrivacyPerson[] = [],
  aliases: string[] = [],
) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "hr"]);
  if (!input.reason?.trim())
    throw new ApiError(422, "erasure_reason", "Erasure reason required");
  const person = await ctx.env.DB.prepare(
    "SELECT source,source_id,revision FROM work_people WHERE workspace_id=? AND id=?",
  )
    .bind(ctx.principal.workspaceId, input.personId)
    .first<{ source: string; source_id: string; revision: number }>();
  const member = person
    ? null
    : await ctx.env.DB.prepare(
        "SELECT roles_json FROM memberships WHERE workspace_id=? AND user_id=?",
      )
        .bind(ctx.principal.workspaceId, input.personId)
        .first<{ roles_json: string }>();
  if (person && person.revision !== input.revision)
    throw new ApiError(409, "revision_conflict", "Person changed");
  const historicalHash = !person && !member ? await hashToken(input.personId) : null;
  const historical = historicalHash ? await ctx.env.DB.prepare(
    "SELECT 1 FROM adoption_tombstones WHERE workspace_id=? AND identity_hash=?")
    .bind(ctx.principal.workspaceId,historicalHash).first() : null;
  if (!person && !member && !historical)
    throw new ApiError(
      404,
      "identity_missing",
      "Workspace identity or scoped historical erasure tombstone required",
    );
  if (
    member &&
    JSON.parse(member.roles_json).includes("owner") &&
    !ctx.principal.roles.includes("owner")
  )
    throw new ApiError(
      403,
      "owner_erasure",
      "Owner identity erasure requires current owner",
    );
  if (historical) {
    if(input.revision !== 0) throw new ApiError(409,"revision_conflict","Historical identity requires revision zero");
    const unresolved = await ctx.env.DB.prepare(`SELECT 1 FROM execution_operations o
      JOIN execution_plans p ON p.workspace_id=o.workspace_id AND p.id=o.plan_id
      WHERE o.workspace_id=? AND o.state IN ('running','unknown','submitted','cancel_requested','effect_verified')
      AND (json_extract(o.step_json,'$.localBeneficiaryId')=? OR json_extract(o.step_json,'$.beneficiaryId')=? OR
        (p.context_type='work' AND p.work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))) LIMIT 1`)
      .bind(ctx.principal.workspaceId,input.personId,input.personId,ctx.principal.workspaceId,input.personId,input.personId).first();
    if(unresolved) throw new ApiError(409,"erasure_pending_remote_reconciliation","Reconcile unresolved effects before historical erasure");
  }
  const attachments = (
    await ctx.env.DB.prepare(
      `SELECT a.blob_key FROM work_attachments a JOIN work_records w ON w.id=a.work_id AND w.workspace_id=a.workspace_id WHERE w.workspace_id=? AND (w.requester_id=? OR w.beneficiary_id=? OR w.id IN (${lifecycleReminderWork}))`,
    )
      .bind(ctx.principal.workspaceId, input.personId, input.personId, ctx.principal.workspaceId, ctx.principal.workspaceId, input.personId)
      .all<{ blob_key: string }>()
  ).results;
  const pendingIdentity=await ctx.env.DB.prepare('SELECT email FROM work_pending_people WHERE workspace_id=? AND id=?').bind(ctx.principal.workspaceId,input.personId).first<{email:string}>();
  const pendingEmailHash=pendingIdentity?await hashToken(pendingIdentity.email):null;
  const w = ctx.principal.workspaceId,
    p = input.personId,
    t = now();
  const erasedPerson=await ctx.env.DB.prepare('SELECT name,attributes_json FROM work_people WHERE workspace_id=? AND id=?').bind(w,p).first<{name:string;attributes_json:string}>();
  const erasedIdentity=await ctx.env.DB.prepare('SELECT name,email FROM users WHERE id=? AND EXISTS(SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=users.id)').bind(p,w).first<{name:string;email:string}>();
  const erasedTokens=[p,erasedPerson?.name,erasedIdentity?.name,erasedIdentity?.email,erasedPerson?JSON.parse(erasedPerson.attributes_json).email:undefined].filter((value):value is string=>typeof value==='string'&&value.length>2);
  // Execute the projection against current rows inside the erasure transaction;
  // a concurrent promotion cannot leave a newly retained recipient behind.
  const versionErasure=[
    ctx.env.DB.prepare('UPDATE work_followup_versions SET notify=NULL WHERE workspace_id=? AND notify=?').bind(w,p),
    ctx.env.DB.prepare(`UPDATE work_followup_versions SET label='[erased]' WHERE workspace_id=? AND (${erasedTokens.map(()=>"instr(lower(label),?)>0").join(' OR ')||'0'})`).bind(w,...erasedTokens.map(token=>token.toLowerCase())),
  ];
  const history = await prepareHistoryErasure(ctx,[p,...aliases],t);
  const guard = id(), bindingGuard = id();
  let changed;
  try { changed = await ctx.env.DB.batch([
    privacyBindingFence(ctx, people, bindingGuard, aliases),
    person
      ? ctx.env.DB.prepare(
          "UPDATE work_people SET name=?,attributes_json='{}',manager_id=NULL,active=0,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?",
        ).bind("[erased]", w, p, input.revision)
      : historical ? ctx.env.DB.prepare(
          "INSERT OR REPLACE INTO work_erasure SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM adoption_tombstones WHERE workspace_id=? AND identity_hash=?)")
          .bind(w,p,t,w,historicalHash)
        : ctx.env.DB.prepare(
          "UPDATE memberships SET active=0 WHERE workspace_id=? AND user_id=?",
        ).bind(w, p),
    ctx.env.DB.prepare(
      "INSERT INTO work_erasure_guards VALUES(?,changes())",
    ).bind(guard),
    ...versionErasure,
    ctx.env.DB.prepare('DELETE FROM configuration_sandboxes WHERE workspace_id=?').bind(w),
    ...(pendingIdentity?[
      ctx.env.DB.prepare('INSERT OR IGNORE INTO adoption_tombstones VALUES(?,?,?)').bind(w,pendingEmailHash,t),
      ctx.env.DB.prepare("UPDATE work_pending_people SET email=?,start_date='',team='[erased]',state='withdrawn',withdrawn_at=? WHERE workspace_id=? AND id=?").bind(`erased-${p}@invalid.local`,t,w,p),
      ctx.env.DB.prepare("UPDATE work_pending_services SET purpose='[erased]',reason='Identity erased',state=CASE WHEN state='held' THEN 'cancelled' ELSE state END WHERE workspace_id=? AND person_id=?").bind(w,p),
    ]:[]),
    ...eraseLifecycleTaskStatements(ctx, p),
    ...history.statements,
    ctx.env.DB.prepare(`UPDATE work_custody SET evidence='[erased]'
      WHERE workspace_id=? AND kind IN ('desk_pickup','write_off')
      AND (person_id IN (SELECT value FROM json_each(?)) OR actor_id IN (SELECT value FROM json_each(?)))`)
      .bind(w,JSON.stringify([p,...aliases]),JSON.stringify([p,...aliases])),
    ctx.env.DB.prepare(`DELETE FROM work_field_values WHERE workspace_id=? AND (updated_by=? OR work_id IN(SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))) AND (field_id IN(SELECT id FROM work_custom_fields WHERE workspace_id=? AND (privacy_class<>'nonpersonal' OR field_type NOT IN('dropdown','multiselect','number','boolean','date'))) OR work_id IN(SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?) AND (sensitivity IN('hr','restricted') OR json_array_length(protected_departments_json)>0 OR department_id IN(SELECT id FROM work_departments WHERE workspace_id=? AND kind='hr'))))`).bind(w,p,w,p,p,w,w,p,p,w),
    ctx.env.DB.prepare('DELETE FROM work_department_members WHERE workspace_id=? AND user_id IN (SELECT value FROM json_each(?))').bind(w,JSON.stringify([p,...aliases])),
    ctx.env.DB.prepare('UPDATE work_department_members SET updated_by=NULL WHERE workspace_id=? AND updated_by IN (SELECT value FROM json_each(?))').bind(w,JSON.stringify([p,...aliases])),
    ctx.env.DB.prepare('DELETE FROM work_department_role_members WHERE workspace_id=? AND user_id IN (SELECT value FROM json_each(?))').bind(w,JSON.stringify([p,...aliases])),
    ctx.env.DB.prepare('UPDATE work_department_role_members SET granted_by=NULL WHERE workspace_id=? AND granted_by IN (SELECT value FROM json_each(?))').bind(w,JSON.stringify([p,...aliases])),
    ctx.env.DB.prepare('UPDATE work_department_roles SET created_by=NULL WHERE workspace_id=? AND created_by IN (SELECT value FROM json_each(?))').bind(w,JSON.stringify([p,...aliases])),
    // Tombstone every current identity in this same transaction. A reviewer may
    // unbind an erased record, but cannot rebind either side during cleanup.
    ...[...new Set([p,...aliases,...people.map(p=>`${p.source}:${p.source_id}`)])].map(value =>
      ctx.env.DB.prepare("INSERT OR IGNORE INTO work_erasure VALUES(?,?,?)").bind(w,value,t)),
    ctx.env.DB.prepare("INSERT OR IGNORE INTO work_erasure VALUES(?,?,?)").bind(
      w,
      person ? `${person.source}:${person.source_id}` : `member:${p}`,
      t,
    ),
    // Clear authored-message notifications before removing their author reference.
    ctx.env.DB.prepare('DELETE FROM work_collaboration_notices WHERE workspace_id=? AND message_id IN(SELECT id FROM work_messages WHERE workspace_id=? AND author_id=?)').bind(w,w,p),
    ctx.env.DB.prepare(
      "UPDATE work_messages SET body='[erased]',author_id=CASE WHEN author_id=? THEN '[erased]' ELSE author_id END WHERE workspace_id=? AND (author_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))",
    ).bind(p, w, p, w, p, p),
    ctx.env.DB.prepare("UPDATE work_access_reviews SET reviewer_id='[erased]' WHERE workspace_id=? AND reviewer_id=?").bind(w,p),
    ctx.env.DB.prepare("UPDATE work_access_review_items SET beneficiary_id='[erased]' WHERE workspace_id=? AND beneficiary_id=?").bind(w,p),
    ctx.env.DB.prepare("UPDATE work_recurring_plans SET title='[erased]',body='[erased]',tasks_json='[]',enabled=0,revision=revision+1 WHERE workspace_id=? AND (creator_id=? OR owner_id=? OR EXISTS(SELECT 1 FROM json_each(tasks_json) WHERE json_extract(value,'$.ownerId')=?))").bind(w,p,p,p),
    ctx.env.DB.prepare("UPDATE work_recurring_tasks SET title='[erased]',owner_id=CASE WHEN owner_id=? THEN '[erased]' ELSE owner_id END,completed_by=CASE WHEN completed_by=? THEN '[erased]' ELSE completed_by END,revision=revision+1 WHERE workspace_id=? AND (owner_id=? OR completed_by=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(p,p,w,p,p,w,p,p),
    ctx.env.DB.prepare("UPDATE work_obligations SET completed_by=CASE WHEN completed_by=? THEN '[erased]' ELSE completed_by END,waived_by=CASE WHEN waived_by=? THEN '[erased]' ELSE waived_by END WHERE workspace_id=? AND (completed_by=? OR waived_by=?)").bind(p,p,w,p,p),
    ctx.env.DB.prepare(`UPDATE work_obligations SET delivery_tracking_number=NULL, delivery_exception=NULL, revision=revision+1
      WHERE workspace_id=? AND beneficiary_id=? AND kind='device.deliver'
        AND (delivery_tracking_number IS NOT NULL OR delivery_exception IS NOT NULL)`).bind(w,p),
    ctx.env.DB.prepare("UPDATE work_knowledge_suggestions SET asker_id='[erased]',articles_json='[]' WHERE workspace_id=? AND asker_id=?").bind(w,p),
    ctx.env.DB.prepare("UPDATE work_time_entries SET note='[erased]',state='completed',last_seen_at=NULL,sequence=sequence+1 WHERE workspace_id=? AND (actor_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(w,p,w,p,p),
    ctx.env.DB.prepare(
      "UPDATE work_records SET title='[erased]',context_json='{}',revision=revision+1 WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)",
    ).bind(w, p, p),
    ctx.env.DB.prepare("UPDATE work_classifications SET current_json=NULL,proposal_json=NULL,reason=NULL,error=NULL,state='erased',proposal_token=NULL,proposal_until=NULL,revision=revision+1 WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))").bind(w,w,p,p),
    ctx.env.DB.prepare("UPDATE work_fulfilments SET purpose='[erased]',catalog_snapshot_json=NULL WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))").bind(w,w,p,p),
    ctx.env.DB.prepare("UPDATE work_fulfilments SET purpose='[erased]',catalog_snapshot_json=NULL WHERE workspace_id=? AND json_extract(catalog_snapshot_json,'$.submittedBy')=?").bind(w,p),
    ctx.env.DB.prepare("UPDATE work_fulfilment_approvals SET comment=NULL WHERE workspace_id=? AND holder_id=?").bind(w,p),
    ctx.env.DB.prepare("UPDATE work_approval_decisions SET comment=NULL WHERE workspace_id=? AND (approver_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(w,p,w,p,p),
    ctx.env.DB.prepare("UPDATE work_approval_tokens SET token_hash=id,state='expired',sent_to='' WHERE workspace_id=? AND (approver_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(w,p,w,p,p),
    ctx.env.DB.prepare("UPDATE work_fulfilment_approvals SET comment=NULL,purpose='[erased]' WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))").bind(w,w,p,p),
    ctx.env.DB.prepare("UPDATE work_fulfilment_amendments SET request_json='{}',prior_json='{}',result_json='{}',reason='Identity erased',state='erased' WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))").bind(w,w,p,p),
    ctx.env.DB.prepare(
      "DELETE FROM work_attachments WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))",
    ).bind(w, w, p, p),
    ctx.env.DB.prepare(
      "UPDATE work_intake_events SET result_json=NULL,error='Identity erased',sender=NULL,subject=NULL,rfc_message_id=NULL,state='erased',lease_token=NULL,lease_until=NULL WHERE workspace_id=? AND (sender=? OR sender IN (SELECT email FROM work_sender_identities WHERE workspace_id=? AND user_id=?) OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))",
    ).bind(w, p, w, p, w, p, p),
    ctx.env.DB.prepare("UPDATE work_mail_deliveries SET state=CASE WHEN state IN ('sending','unknown') THEN 'unknown' ELSE 'failed' END,provider_ref=NULL,error='erased',mail_message_id=id WHERE workspace_id=? AND work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?))").bind(w, w, p, p),
    ctx.env.DB.prepare(
      "DELETE FROM work_sender_identities WHERE workspace_id=? AND user_id=?",
    ).bind(w, p),
    ctx.env.DB.prepare("DELETE FROM work_contact_points WHERE workspace_id=? AND user_id=?").bind(w, p),
    ctx.env.DB.prepare("DELETE FROM work_agent_presence WHERE workspace_id=? AND user_id=?").bind(w, p),
    ctx.env.DB.prepare("UPDATE work_handoffs SET requester_id=CASE WHEN requester_id=? THEN '[erased]' ELSE requester_id END,agent_id=CASE WHEN agent_id=? THEN '[erased]' ELSE agent_id END WHERE workspace_id=? AND (requester_id=? OR agent_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(p, p, w, p, p, w, p, p),
    ctx.env.DB.prepare("UPDATE work_calls SET caller=NULL,recording_url=NULL,user_id=NULL,state=CASE WHEN state='unmatched' THEN 'dismissed' ELSE state END WHERE workspace_id=? AND (user_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(w, p, w, p, p),
    ctx.env.DB.prepare("UPDATE work_walkups SET outcome=NULL,person_id='[erased]' WHERE workspace_id=? AND (person_id=? OR work_id IN (SELECT id FROM work_records WHERE workspace_id=? AND (requester_id=? OR beneficiary_id=?)))").bind(w, p, w, p, p),
    ctx.env.DB.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)").bind(
      id(),
      w,
      ctx.principal.userId,
      "work.person_erased",
      p,
      JSON.stringify({ contentRemoved: true, historyCounts: history.counts }),
      t,
    ),
    ...attachments.map((a) =>
      ctx.env.DB.prepare(
        "INSERT OR IGNORE INTO work_blob_erasure VALUES(?,?,?,NULL,NULL)",
      ).bind(w, a.blob_key, t),
    ),
    ctx.env.DB.prepare("DELETE FROM work_erasure_guards WHERE id=?").bind(
      guard,
    ),
    ctx.env.DB.prepare("DELETE FROM work_fulfilment_link_guards WHERE id=?").bind(bindingGuard),
  ]); } catch(error) {
    if(/CHECK constraint failed/i.test(String(error)))
      throw new ApiError(409, "revision_conflict", "Person or reviewed binding changed; reload before erasure");
    throw error;
  }
  if (!changed[1].meta.changes)
    throw new ApiError(409, "revision_conflict", "Person changed");
  await eraseKnowledgeDraftPerson(ctx, p);
  await eraseApplicationSnapshots(ctx,p);
  await eraseCollaborationPerson(ctx,p);
  const failed = await processBlobErasure(ctx);
  return {
    personId: p,
    state: failed.length ? "content_erased_blob_cleanup_pending" : "erased",
    unresolvedBlobKeys: failed,
    historyCounts: history.counts,
    retained:
      "Anonymized work, operation, source replay tombstones and audit identities",
  };
}

export async function processBlobErasure(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "hr"]);
  const rows = (
    await ctx.env.DB.prepare(
      "SELECT blob_key FROM work_blob_erasure WHERE workspace_id=? AND deleted_at IS NULL LIMIT 100",
    )
      .bind(ctx.principal.workspaceId)
      .all<{ blob_key: string }>()
  ).results;
  const failed: string[] = [];
  for (const row of rows) {
    try {
      await ctx.env.ATTACHMENTS.delete(row.blob_key);
      await ctx.env.DB.prepare(
        "UPDATE work_blob_erasure SET deleted_at=?,last_error=NULL WHERE workspace_id=? AND blob_key=?",
      )
        .bind(now(), ctx.principal.workspaceId, row.blob_key)
        .run();
    } catch (error) {
      failed.push(row.blob_key);
      await ctx.env.DB.prepare(
        "UPDATE work_blob_erasure SET last_error=? WHERE workspace_id=? AND blob_key=?",
      )
        .bind(
          error instanceof Error ? error.message : "R2 deletion unavailable",
          ctx.principal.workspaceId,
          row.blob_key,
        )
        .run();
    }
  }
  return failed;
}
