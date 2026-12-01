import { archiveMutationRun } from './archive-fence';
import { mapArchiveRow } from './archive-schema';
import { isArchiveAlias } from '../history/archive-identities.mjs';
import { decodeHistory } from '../history/registry';
import { restoreAdoptionRecord as restoreWork } from '../work/restore';
import { now } from '../../platform/http';
import { check, sha, encode, type AdoptionContext, type Row } from './core';
import type { NativeRecord } from './import';
export const workRestoreTables = new Set(['work_departments', 'work_department_roles', 'work_approval_stages','work_knowledge_drafts', 'work_canned_responses', 'work_time_entries', 'work_records', 'work_messages', 'work_attachments', 'work_people', 'work_pending_people', 'work_pending_services', 'work_assets', 'work_recurring_plans', 'work_recurring_occurrences', 'work_recurring_tasks', 'work_asset_financials', 'work_custody', 'work_asset_contracts', 'work_asset_repairs', 'work_classifications', 'work_lifecycle', 'work_obligations', 'work_knowledge', 'work_knowledge_attachments', 'work_article_versions', 'work_catalog_values', 'work_catalog', 'work_fulfilments', 'work_calendars', 'work_commitments']);
export async function mapId(ctx: AdoptionContext, source: string, old: string, kind = 'record') {
    const prior = await ctx.env.DB.prepare('SELECT target_id FROM adoption_identity_map WHERE workspace_id=? AND source_id=? AND source_key=?').bind(ctx.principal.workspaceId, source, old).first<{
        target_id: string;
    }>();
    if (prior)
        return prior.target_id;
    const digest = await sha(encode([ctx.principal.workspaceId, source, old]));
    const uuid = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    await archiveMutationRun(ctx, ctx.env.DB.prepare('INSERT OR IGNORE INTO adoption_identity_map VALUES(?,?,?,?,?,NULL,?)').bind(ctx.principal.workspaceId, source, old, uuid, kind, now()));
    return uuid;
}
export async function mapRow(ctx: AdoptionContext, source: string, row: Row, table:string) {
    const mappings=(await ctx.env.DB.prepare('SELECT source_key,target_id FROM adoption_identity_map WHERE workspace_id=? AND source_id=?').bind(ctx.principal.workspaceId,source).all<{source_key:string;target_id:string}>()).results;
    const map=new Map(mappings.map(r=>[r.source_key,r.target_id]));
    const replace=(value:string)=>isArchiveAlias(value)?value:map.get(value)??value;
    return mapArchiveRow(table,row,{workspaceId:ctx.principal.workspaceId,person:replace,business:replace}) as Row;
}
export async function restoreNativeWork(ctx: AdoptionContext, r: NativeRecord, source: string) { check(workRestoreTables.has(r.table), 'unsupported_work_restore'); const result = await restoreWork(ctx, { table: r.table, row: r.row, sourceId: source, sourceKey: `${r.table}:${r.key}` }); return { state: 'restored' as const, reason: result.state }; }

/** Only materialize typed swap receipts whose serial-level custody was restored from this source. */
export async function restoreSwapReceipt(ctx: AdoptionContext, row: Row, source: string) {
    const event = decodeHistory(row.detail_json);
    if (event?.action !== 'work.asset_custody_changed' || event.record.kind !== 'asset' ||
        event.record.id !== row.target || event.protection !== 'normal') return false;
    const db = ctx.env.DB, w = ctx.principal.workspaceId;
    const result = await archiveMutationRun(ctx, db.prepare(`INSERT INTO audit_events
        SELECT c.id,c.workspace_id,?,? ,c.asset_id,?,c.created_at FROM work_custody c
        JOIN work_restore_records r ON r.workspace_id=c.workspace_id AND r.record_id=c.id AND r.table_name='work_custody'
        WHERE c.workspace_id=? AND c.id=? AND c.asset_id=? AND c.created_at=? AND c.kind IN ('desk_pickup','write_off')
          AND r.source_id=? ON CONFLICT(id) DO NOTHING`)
        .bind(row.actor_id,row.action,row.detail_json,w,row.id,row.target,row.created_at,source));
    return Boolean(result.meta.changes || await db.prepare(
        "SELECT 1 FROM audit_events WHERE workspace_id=? AND id=? AND target=? AND action='work.asset_custody_changed'")
        .bind(w,row.id,row.target).first());
}
