import { ApiError } from '../../platform/http';
import { dropdownValue, type ClassifiedDropdown } from '../mcp/field-classification';
import type { WorkContext } from './core';
import { workReadSql } from './department-spaces';
import { currentWorkPrincipal } from './identity';

export const intakeDropdown = (field: string) => `${field}.intake_enabled=1 AND
  ${field}.field_type='dropdown' AND ${field}.privacy_class='nonpersonal' AND
  ${field}.privacy_classified_by IS NOT NULL AND ${field}.privacy_classified_at IS NOT NULL`;

/** SQL aliases come from the callers' fixed queries. */
export const visibleIntakeValue = (field: string, value: string, work: string) => `${intakeDropdown(field)}
  AND EXISTS(SELECT 1 FROM json_each(${field}.kinds_json) k WHERE k.value=CASE ${work}.kind WHEN 'request' THEN 'service_request' ELSE ${work}.kind END)
  AND EXISTS(SELECT 1 FROM json_each(${field}.options_json) o WHERE o.value=${value}.value)`;

export async function intakeFields(ctx: WorkContext) {
  return (await ctx.env.DB.prepare(`SELECT f.id,f.name,f.options_json,f.kinds_json
    FROM work_custom_fields f WHERE f.workspace_id=? AND ${intakeDropdown('f')} ORDER BY f.name,f.id`)
    .bind(ctx.principal.workspaceId).all<ClassifiedDropdown>()).results;
}

export async function readIntakeFields(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  return (await intakeFields(ctx)).map(field => ({
    id: field.id, name: field.name,
    options: JSON.parse(field.options_json) as string[],
    kinds: JSON.parse(field.kinds_json) as string[],
  }));
}

export function intakeSelections(input: unknown): Record<string, string> {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ApiError(422, 'intake_fields', 'Supply fieldValues as an object keyed by intake field ID');
  const entries = Object.entries(input);
  if (entries.some(([, value]) => typeof value !== 'string'))
    throw new ApiError(422, 'intake_field_value', 'Choose a configured intake option for this request type');
  return Object.fromEntries(entries);
}

export async function validateIntakeValues(ctx: WorkContext, kind: string, values: Record<string, string>, key: string, hash: string) {
  const entries = Object.entries(values);
  if (!entries.length) return;
  const fields = new Map((await intakeFields(ctx)).map(field => [field.id, field]));
  if (entries.every(([id, value]) => {
    const field = fields.get(id);
    return field && JSON.parse(field.kinds_json).includes(kind) && dropdownValue(field, value) !== undefined;
  })) return;
  // A recorded request can be replayed after its options have been withdrawn.
  // The creation batch still checks the fingerprint and gates all new writes.
  const { workspaceId, userId } = ctx.principal;
  const replay = await ctx.env.DB.prepare('SELECT 1 FROM work_records WHERE workspace_id=? AND requester_id=? AND dedup_key=? AND request_hash=?')
    .bind(workspaceId, userId, key, hash).first();
  if (!replay) throw new ApiError(422, 'intake_field_value', 'Choose a configured intake option for this request type');
}

export function intakeValueStatements(ctx: WorkContext, workId: string, kind: string, values: Record<string,string>, at: string) {
  if (!Object.keys(values).length) return [];
  const { workspaceId, userId } = ctx.principal, db = ctx.env.DB, json = JSON.stringify(values);
  // A retry matches the original fingerprint and never overwrites a subsequent agent edit.
  // For a new request, fence both the field classification and option in the ticket batch.
  return [
    db.prepare(`INSERT INTO work_field_values(workspace_id,work_id,field_id,value,updated_by,updated_at)
      SELECT w.workspace_id,w.id,f.id,v.value,?,? FROM work_records w CROSS JOIN json_each(?) v
      JOIN work_custom_fields f ON f.workspace_id=w.workspace_id AND f.id=v.key
      WHERE w.workspace_id=? AND w.id=? AND ${intakeDropdown('f')}
        AND EXISTS(SELECT 1 FROM json_each(f.kinds_json) k WHERE k.value=?)
        AND EXISTS(SELECT 1 FROM json_each(f.options_json) o WHERE o.value=v.value)`)
      .bind(userId, at, json, workspaceId, workId, kind),
    db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN
      NOT EXISTS(SELECT 1 FROM work_records WHERE workspace_id=? AND id=?)
      OR (SELECT COUNT(*) FROM work_field_values WHERE workspace_id=? AND work_id=?)=?
      THEN 1 ELSE 0 END)`)
      .bind(workId + ':intake', workspaceId, workId, workspaceId, workId, Object.keys(values).length),
    db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(workId + ':intake'),
  ];
}

export interface IntakeValue { id: string; name: string; value: string }
export async function intakeValuesByWork(ctx: WorkContext, workIds: string[]) {
  const byWork = new Map<string, IntakeValue[]>();
  if (!workIds.length) return byWork;
  const rows = await ctx.env.DB.prepare(`SELECT v.work_id,f.id,f.name,v.value
    FROM work_field_values v JOIN work_custom_fields f ON f.workspace_id=v.workspace_id AND f.id=v.field_id
    JOIN work_records w ON w.workspace_id=v.workspace_id AND w.id=v.work_id
    WHERE v.workspace_id=? AND v.work_id IN (SELECT value FROM json_each(?)) AND ${visibleIntakeValue('f', 'v', 'w')}
    AND EXISTS(SELECT 1 FROM (
      SELECT workspace_id,user_id,(SELECT json_group_array(value) FROM json_each(roles_json)
        WHERE value IN (SELECT value FROM json_each(?))) roles_json
      FROM memberships WHERE active=1
    ) m WHERE m.workspace_id=w.workspace_id AND m.user_id=? AND ${workReadSql()})
    ORDER BY f.name,f.id`).bind(ctx.principal.workspaceId, JSON.stringify(workIds),
      JSON.stringify(ctx.principal.roles), ctx.principal.userId)
    .all<IntakeValue & { work_id: string }>();
  for (const { work_id, ...value } of rows.results) {
    const existing = byWork.get(work_id);
    if (existing) existing.push(value);
    else byWork.set(work_id, [value]);
  }
  return byWork;
}
