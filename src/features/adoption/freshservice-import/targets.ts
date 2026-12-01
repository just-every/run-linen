import type { D1TargetAdapter, D1Sql, D1Database, TargetRow } from '../../../modules/import-kit/src/d1/index';
import { canonicalJson } from '../../../modules/import-kit/src/d1/index';
import { savedAttachmentKeySql } from '../../work/attachment-bytes';

export const workColumns = ['id','workspace_id','requester_id','beneficiary_id','kind','title','state','sensitivity','assignee_id','impact','revision','created_at','updated_at','closed_at','paused_at','paused_ms','response_at','resolution_at','context_json','dedup_key','request_hash','pending_person_id','merged_into','split_from','parent_id'];
const messageColumns = ['id','workspace_id','work_id','author_id','visibility','body','source_key','created_at'];
const attachmentColumns = ['id','workspace_id','work_id','visibility','blob_key','name','content_type','size','sha256','created_at','catalog_id','fulfilment_id'];
const savedAttachments = `workspace_id=? AND work_id=? AND ${savedAttachmentKeySql}`;
// A later native attachment, fulfilment, execution or intake prevents deletion.
const dependents = ['work_attachments','work_lifecycle','work_obligations','work_fulfilments','work_commitments','work_catalog_reservations','execution_plans','execution_outbox','work_fulfilment_execution','work_fulfilment_amendments','work_fulfilment_approvals','intelligence_investigations','intelligence_pending_fulfilments','intelligence_fulfilment_runs','work_intake_events','work_pending_services'];
const sql = (sql: string, ...params: any[]): D1Sql => ({ sql, params });
function predicates(table: string, columns: string[], rows: any[], where: string, params: any[]): D1Sql {
  const parts = [`(SELECT COUNT(*) FROM ${table} WHERE ${where})=?`], bindings = [...params, rows.length];
  for (const row of rows) { parts.push(`EXISTS(SELECT 1 FROM ${table} WHERE ${where} AND ${columns.map(c => `${c} IS ?`).join(' AND ')})`); bindings.push(...params, ...columns.map(c => row[c])); }
  return sql(parts.join(' AND '), ...bindings);
}
const insert = (table: string, columns: string[], row: any) => sql(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`, ...columns.map(c => row[c]));
export const removeSavedAttachments = (destination: string, workId: string) => sql(`DELETE FROM work_attachments WHERE ${savedAttachments}`, destination, workId);

export const freshserviceTargets: D1TargetAdapter = {
  async read(db, destination, kind, id) {
    if (kind !== 'work') throw new Error('UNSUPPORTED_FRESHSERVICE_TARGET');
    // Only the columns an import writes: native columns added later (DESK-001's group) are not import state.
    const work = await db.prepare(`SELECT ${workColumns.join(',')} FROM work_records WHERE workspace_id=? AND id=?`).bind(destination,id).first();
    const marker = await db.prepare('SELECT * FROM freshservice_import_items WHERE workspace_id=? AND work_id=?').bind(destination,id).first();
    if (!work && !marker) return undefined;
    if (!work || !marker) throw new Error('FRESHSERVICE_NATIVE_INTEGRITY');
    const messages = (await db.prepare('SELECT * FROM work_messages WHERE workspace_id=? AND work_id=? ORDER BY id').bind(destination,id).all()).results;
    const attachments = (await db.prepare(`SELECT ${attachmentColumns.join(',')}, (SELECT base64 FROM work_attachment_bytes
      WHERE workspace_id=a.workspace_id AND attachment_id=a.id) AS base64 FROM work_attachments a WHERE ${savedAttachments} ORDER BY id`)
      .bind(destination,id).all()).results;
    const related = await Promise.all(dependents.map(async table => (await db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE workspace_id=? AND work_id=?`).bind(destination,id).first())!.n));
    return { destination, targetKind: kind, targetId: id, revision: marker.import_revision, value: { work, messages, related, identities: JSON.parse(marker.identities_json), ...(attachments.length ? {attachments} : {}) } } as TargetRow;
  },
  matches(row, destination, kind, id) {
    const parts = this.matchesParts!(row,destination,kind,id);
    return sql(parts.map(p => `(${p.sql})`).join(' AND '), ...parts.flatMap(p => p.params ?? []));
  },
  matchesParts(row, destination, kind, id) {
    if (kind !== 'work') throw new Error('UNSUPPORTED_FRESHSERVICE_TARGET');
    const value = row?.value as any;
    return [
      predicates('work_records', workColumns, value ? [value.work] : [], 'workspace_id=? AND id=?', [destination,id]),
      sql('(SELECT COUNT(*) FROM work_messages WHERE workspace_id=? AND work_id=?)=?',destination,id,value?.messages.length ?? 0),
      ...(value?.messages ?? []).map((message:any)=>predicates('work_messages',messageColumns,[message],'workspace_id=? AND work_id=? AND id=?',[destination,id,message.id])),
      ...(value?.attachments ?? []).flatMap((attachment:any) => [
        predicates('work_attachments', attachmentColumns, [attachment], 'workspace_id=? AND work_id=? AND id=?', [destination,id,attachment.id]),
        sql('EXISTS(SELECT 1 FROM work_attachment_bytes WHERE workspace_id=? AND attachment_id=? AND base64=?)', destination, attachment.id, attachment.base64),
      ]),
      predicates('freshservice_import_items', ['workspace_id','work_id','import_revision','identities_json'], row ? [{workspace_id:destination,work_id:id,import_revision:row.revision,identities_json:canonicalJson(value.identities)}] : [], 'workspace_id=? AND work_id=?', [destination,id]),
      ...dependents.map((table,i) => sql(`(SELECT COUNT(*) FROM ${table} WHERE workspace_id=? AND work_id=?)=?`,destination,id,value?.related[i] ?? 0)),
    ];
  },
  write(row) {
    const value = row.value as any;
    return [...this.remove(row.destination,row.targetKind,row.targetId), insert('work_records',workColumns,value.work),
      ...value.messages.map((message:any) => insert('work_messages',messageColumns,message)),
      ...(value.attachments ?? []).flatMap((attachment:any) => [
        insert('work_attachments',attachmentColumns,attachment),
        sql('INSERT INTO work_attachment_bytes(attachment_id,workspace_id,base64) VALUES(?,?,?)', attachment.id,row.destination,attachment.base64),
      ]),
      sql('INSERT INTO freshservice_import_items VALUES(?,?,?,?)',row.destination,row.targetId,row.revision,canonicalJson(value.identities))];
  },
  remove(destination, _kind, id) { return [removeSavedAttachments(destination,id),sql('DELETE FROM work_messages WHERE workspace_id=? AND work_id=?',destination,id),sql('DELETE FROM work_records WHERE workspace_id=? AND id=?',destination,id),sql('DELETE FROM freshservice_import_items WHERE workspace_id=? AND work_id=?',destination,id)]; },
  async list(db, destination) {
    const ids = (await db.prepare('SELECT work_id FROM freshservice_import_items WHERE workspace_id=? ORDER BY work_id').bind(destination).all()).results;
    return Promise.all(ids.map(row => this.read(db,destination,'work',row.work_id) as Promise<TargetRow>));
  },
  matchesCount(count, destination) { return sql('(SELECT COUNT(*) FROM freshservice_import_items WHERE workspace_id=?)=?',destination,count); },
};
export const emptyRelated = (attachmentCount = 0) => dependents.map(table => table === 'work_attachments' ? attachmentCount : 0);
