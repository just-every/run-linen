import { ApiError } from '../../platform/http';
import { permit, type WorkContext } from './core';
import { currentWorkPrincipal } from './identity';
import { departmentReportScope } from './department-report-scope';
import { departmentNotHrSql } from './department-spaces';
import { dto, readable, type RecordRow } from '../services/store';
import { intakeFields, visibleIntakeValue } from './desk-intake';

export const reportSources = {
  tickets: ['id','title','kind','state','priority','location','departmentId','assigneeId','revision','createdAt','updatedAt','closedAt'],
  assets: ['id','serial','state','location','personId','source','revision','observedAt'],
  changes: ['id','title','state','changeType','serviceId','ownerId','revision','createdAt','updatedAt'],
  lifecycle: ['id','workId','personId','kind','effectiveAt','timezone','revision','cancelledAt'],
} as const;
export type ReportSource = keyof typeof reportSources;
export type ReportCell = string | number | null;
export type ReportRow = Record<string, ReportCell>;
export interface ReportDefinition { source: ReportSource; columns: string[]; filters?: Record<string, ReportCell>; groupBy?: string }
export async function reportReader(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner','operator','auditor']);
}
const customPrefix = 'custom:';
const intakeColumnLabels = async (ctx: WorkContext) => Object.fromEntries(
  (await intakeFields(ctx)).map(field => [customPrefix + field.id, field.name]),
);
export async function reportSchema(ctx: WorkContext) {
  await reportReader(ctx);
  const columnLabels = await intakeColumnLabels(ctx);
  return { sources: { ...reportSources, tickets: [...reportSources.tickets, ...Object.keys(columnLabels)] }, columnLabels };
}
function reportDefinition(input: unknown, intakeColumns: string[]): ReportDefinition {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(422,'report_definition','Report definition required');
  const q = input as ReportDefinition;
  const fields = q.source === 'tickets' ? [...reportSources.tickets, ...intakeColumns]
    : Object.hasOwn(reportSources,q.source) ? reportSources[q.source] as readonly string[] : null;
  if (!fields || !Array.isArray(q.columns) || !q.columns.length || q.columns.length > fields.length || q.columns.some(c=>typeof c!=='string'||!fields.includes(c)) || new Set(q.columns).size!==q.columns.length)
    throw new ApiError(422,'report_columns','Choose a source and distinct supported columns');
  if(q.groupBy!==undefined && (typeof q.groupBy!=='string'||!fields.includes(q.groupBy))) throw new ApiError(422,'report_group','Choose a supported grouping field');
  if(q.filters!==undefined && (!q.filters || typeof q.filters!=='object' || Array.isArray(q.filters) || Object.keys(q.filters).length>fields.length || Object.entries(q.filters).some(([k,v])=>!fields.includes(k) || !(v===null || typeof v==='string'&&v.length<=500 || typeof v==='number'&&Number.isFinite(v)))))
    throw new ApiError(422,'report_filter','Filters must be exact supported field values');
  return {source:q.source,columns:q.columns,filters:q.filters??{},...(q.groupBy?{groupBy:q.groupBy}:{})};
}
/** Report population is separate from capped conversational lists and never projects private context. */
export async function reportRows(ctx: WorkContext, source: ReportSource, intakeColumns: string[] = []): Promise<ReportRow[]> {
  await reportReader(ctx);
  const db=ctx.env.DB,w=ctx.principal.workspaceId;
  let rows: ReportRow[];
  if(source==='tickets') {
    const scope=departmentReportScope(ctx);
    const fieldIds = intakeColumns.map(column => column.slice(customPrefix.length));
    const customProjection = fieldIds.length ? `, (SELECT json_group_object('custom:'||f.id,v.value)
      FROM work_field_values v JOIN work_custom_fields f ON f.workspace_id=v.workspace_id AND f.id=v.field_id
      WHERE v.workspace_id=w.workspace_id AND v.work_id=w.id AND f.id IN (SELECT value FROM json_each(?))
      AND ${visibleIntakeValue('f', 'v', 'w')}) intake_json` : '';
    const result=await db.prepare(`SELECT w.id,w.title,w.kind,w.state,
      (SELECT json_extract(c.current_json,'$.priority') FROM work_classifications c WHERE c.workspace_id=w.workspace_id AND c.work_id=w.id) priority,
      CASE WHEN json_type(w.context_json,'$.location')='text' THEN json_extract(w.context_json,'$.location') ELSE NULL END location,
      w.department_id departmentId,w.assignee_id assigneeId,w.revision,w.created_at createdAt,MAX(w.updated_at,COALESCE((SELECT MAX(m.created_at) FROM work_messages m WHERE m.workspace_id=w.workspace_id AND m.work_id=w.id AND m.visibility='public'),w.updated_at)) updatedAt,w.closed_at closedAt${customProjection}
      FROM work_records w WHERE w.workspace_id=? AND w.sensitivity='normal' AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=w.workspace_id AND e.person_id IN(w.requester_id,w.beneficiary_id)) AND ${departmentNotHrSql('w')} AND ${scope.sql} ORDER BY w.id LIMIT 10001`)
      .bind(...(fieldIds.length ? [JSON.stringify(fieldIds)] : []), w, ...scope.bindings).all<ReportRow & {intake_json?: string}>();
    rows=result.results.map(({ intake_json, ...row }) => {
      if (!intake_json) return row;
      const intake = JSON.parse(intake_json) as ReportRow;
      return { ...row, ...Object.fromEntries(intakeColumns.map(column => [column, intake[column] ?? null])) };
    });
  } else if(source==='assets') {
    permit(ctx,['owner','operator']);
    rows=(await db.prepare('SELECT id,serial,state,location,person_id personId,source,revision,observed_at observedAt FROM work_assets WHERE workspace_id=? ORDER BY id LIMIT 10001').bind(w).all<ReportRow>()).results;
  } else if(source==='lifecycle') {
    permit(ctx,['owner']);
    rows=(await db.prepare('SELECT id,work_id workId,person_id personId,kind,effective_at effectiveAt,timezone,revision,cancelled_at cancelledAt FROM work_lifecycle WHERE workspace_id=? ORDER BY id LIMIT 10001').bind(w).all<ReportRow>()).results;
  } else {
    const result=await db.prepare("SELECT * FROM svc_records WHERE workspace_id=? AND kind='change' ORDER BY id LIMIT 10001").bind(w).all<RecordRow>();
    if(result.results.length>10000) throw new ApiError(422,'report_size','Report source exceeds 10000 rows; narrow the installed population before exporting');
    rows=result.results.map(dto).filter(r=>readable(ctx.principal,r)).map(r=>({id:r.id,title:typeof r.data.title==='string'?r.data.title:null,state:typeof r.data.state==='string'?r.data.state:null,changeType:typeof r.data.changeType==='string'?r.data.changeType:null,serviceId:typeof r.data.serviceId==='string'?r.data.serviceId:null,ownerId:r.ownerId,revision:r.revision,createdAt:r.createdAt,updatedAt:r.updatedAt}));
  }
  if(rows.length>10000) throw new ApiError(422,'report_size','Report source exceeds 10000 rows; no truncated export was produced');
  return rows;
}
export async function buildReport(ctx: WorkContext, input: unknown) {
  await reportReader(ctx);
  const fields = (input as Partial<ReportDefinition> | null)?.source === 'tickets' ? await intakeFields(ctx) : [];
  const labels = Object.fromEntries(fields.map(field => [customPrefix + field.id, field.name]));
  const definition=reportDefinition(input, Object.keys(labels));
  for (const field of fields) {
    const value = definition.filters?.[customPrefix + field.id];
    if (value != null && !JSON.parse(field.options_json).includes(value))
      throw new ApiError(422, 'report_filters', 'Choose a configured option for the intake field filter');
  }
  const selected = new Set([...definition.columns, ...Object.keys(definition.filters ?? {}), definition.groupBy]);
  const columnLabels = Object.fromEntries(Object.entries(labels).filter(([key]) => selected.has(key)));
  const source=await reportRows(ctx,definition.source,Object.keys(columnLabels));
  if (Object.keys(columnLabels).length) {
    const currentLabels = await intakeColumnLabels(ctx);
    if (Object.keys(columnLabels).some(key => currentLabels[key] !== columnLabels[key]))
      throw new ApiError(409, 'report_scope_changed', 'Intake fields changed; refresh the report');
  }
  const matching=source.filter(row=>Object.entries(definition.filters??{}).every(([k,v])=>row[k]===v));
  let columns=definition.columns, rows:ReportRow[];
  if(definition.groupBy) {
    const key=definition.groupBy, groups=new Map<ReportCell,number>();
    for(const row of matching)groups.set(row[key],(groups.get(row[key])??0)+1);
    columns=[key,'count'];rows=[...groups].sort(([a],[b])=>String(a).localeCompare(String(b))).map(([value,count])=>({[key]:value,count}));
  } else rows=matching.map(row=>Object.fromEntries(columns.map(c=>[c,row[c]])));
  return {source:definition.source,columns,rows,total:matching.length,scope:'Current reader source permissions; tickets exclude restricted, HR and retained HR. No private messages, quotes or arbitrary context.',definition,
    ...(Object.keys(columnLabels).length ? { columnLabels } : {})};
}
