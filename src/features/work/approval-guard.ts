import { id } from '../../platform/http';
import type { WorkContext } from './core';

/** Capture the decision's authority inputs before evaluating them. The transaction compares these again before any
 * decision/token write, including group withdrawal, delegation changes and competing decisions on a parallel stage. */
export async function approvalGuard(ctx: WorkContext, workId: string, catalogId: string, checkEffect = false) {
  const db = ctx.env.DB, w = ctx.principal.workspaceId, guardId = id();
  const sources = [
    ['work_records', 'id,revision,state', 'id=?', [workId]],
    ['work_fulfilments', 'id,revision,beneficiary_id,purpose,expires_at,application_json', 'work_id=?', [workId]],
    ['work_catalog', 'id,revision,owner_id,requires_manager,approvals_json', 'id IN (SELECT catalog_id FROM work_fulfilments WHERE workspace_id=? AND work_id=?)', [w, workId]],
    ['work_people', 'id,revision,member_id,binding_id,manager_id,active,merged_into', 'member_id IN (SELECT beneficiary_id FROM work_fulfilments WHERE workspace_id=? AND work_id=?)', [w, workId]],
    ['memberships', 'user_id,active,roles_json', '1', []],
    ['work_group_members', 'group_id,user_id', '1', []],
    ['work_delegations', 'id,manager_id,delegate_id,starts_at,expires_at,revoked_at', '1', []],
    ['work_approval_decisions', 'id,stage_key,approver_id,decision,inert,work_revision,fulfilment_revision,catalog_revision', 'work_id=? AND fulfilment_id IN (SELECT id FROM work_fulfilments WHERE workspace_id=? AND catalog_id=?)', [workId,w,catalogId]],
    ['work_approval_stages', 'fulfilment_id,stage_key,definition_json,applies,active_at', 'work_id=? AND fulfilment_id IN (SELECT id FROM work_fulfilments WHERE workspace_id=? AND catalog_id=?)', [workId,w,catalogId]],
    ['svc_records', 'id,revision,owner_id', "kind='application'", []],
  ] as const;
  const conditions: string[] = [], bindings: unknown[] = [];
  for (const [table, columns, condition, args] of sources) {
    const sql = `SELECT json_group_array(json_array(${columns})) value FROM (SELECT ${columns} FROM ${table} WHERE workspace_id=? AND ${condition} ORDER BY ${columns.split(',')[0]},rowid)`;
    const params = [w, ...args];
    const row = await db.prepare(sql).bind(...params).first<{ value: string }>();
    conditions.push(`(${sql})=?`); bindings.push(...params, row!.value);
  }
  if (checkEffect) {
    // Manager-grant revocation/expiry and capacity loss also fence a local fulfillment effect.
    const effectSources = [
      [`SELECT json_group_array(json_array(id,grant_id,grant_version)) value FROM (
        SELECT a.id,a.grant_id,a.grant_version FROM work_fulfilment_approvals a
        WHERE a.workspace_id=? AND a.work_id=? AND (a.grant_id IS NULL OR EXISTS(
          SELECT 1 FROM execution_grants g WHERE g.workspace_id=a.workspace_id AND g.id=a.grant_id AND g.version=a.grant_version
          AND g.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND NOT EXISTS(SELECT 1 FROM execution_grant_revocations r WHERE r.workspace_id=g.workspace_id AND r.grant_id=g.id AND r.version=g.version)
          AND NOT EXISTS(SELECT 1 FROM execution_grants n WHERE n.workspace_id=g.workspace_id AND n.id=g.id AND n.version>g.version)))
        ORDER BY a.id)`, [w,workId]],
      [`SELECT json_group_array(json_array(work_id,beneficiary_id)) value FROM (
        SELECT work_id,beneficiary_id FROM work_catalog_reservations WHERE workspace_id=? AND catalog_id=? AND released_at IS NULL ORDER BY work_id)`,
        [w,catalogId]],
    ] as const;
    for (const [sql,params] of effectSources) {
      const snapshot=await db.prepare(sql).bind(...params).first<{value:string}>();
      conditions.push(`(${sql})=?`); bindings.push(...params,snapshot!.value);
    }
  }
  // Compare effective holders too: a delegation can start/expire during the decision without any row being edited.
  // SQLite evaluates 'now' again at the guarded write, so crossing that boundary cannot record stale authority.
  const holderSql=`SELECT json_group_array(json_array(m.user_id,COALESCE((SELECT d.delegate_id FROM work_delegations d
    JOIN memberships h ON h.workspace_id=d.workspace_id AND h.user_id=d.delegate_id AND h.active=1
    WHERE d.workspace_id=m.workspace_id AND d.manager_id=m.user_id AND d.revoked_at IS NULL
    AND d.starts_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND d.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND EXISTS(SELECT 1 FROM json_each(h.roles_json) r WHERE r.value IN ('approver','owner')) ORDER BY d.starts_at DESC LIMIT 1),m.user_id))) value
    FROM (SELECT workspace_id,user_id FROM memberships WHERE workspace_id=? AND active=1 ORDER BY user_id) m`;
  const holders=await db.prepare(holderSql).bind(w).first<{value:string}>();
  conditions.push(`(${holderSql})=?`);bindings.push(w,holders!.value);
  return {
    start: db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN ${conditions.join(' AND ')} THEN 1 ELSE 0 END)`).bind(guardId, ...bindings),
    end: db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guardId),
  };
}
