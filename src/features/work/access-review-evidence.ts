import type { Action, Operation, Step } from '../execution/types';
import { workReadSql } from './department-spaces';

// Only the action families for which Linen's catalog and independent workflow
// verifier can establish the same access scope in both directions.
export const removalAction = { 'group.add': 'group.remove', 'license.add': 'license.remove' } as const;
type AddAction = keyof typeof removalAction;

export function removalFor(source: Step): Action | undefined {
  return removalAction[source.action as AddAction];
}

function sameAccessScope(operation: string, source: string) {
  return ['connectionId','target','beneficiaryId','localBeneficiaryId'].map(field =>
    `json_extract(${operation}.step_json,'$.${field}')=json_extract(${source}.step_json,'$.${field}')`
  ).join(' AND ');
}

// An app assignment authorizes ordinary entitlement review. Scoped source
// records still require their own current ticket readership.
export function reviewTicketScope(work: string, member: string) {
  return `((${work}.sensitivity='normal' AND ${work}.department_id IS NULL
    AND json_array_length(${work}.protected_departments_json)=0) OR ${workReadSql(work,member,false)})`;
}

// A later observed state of this exact provider resource supersedes the grant.
export function laterAccessEvidence(operation: string, verification: string, source: string) {
  return `${operation}.workspace_id=${source}.workspace_id
    AND ${operation}.resource=${source}.resource
    AND ${operation}.state='verified'
    AND ${verification}.state='verified'
    AND ${sameAccessScope(operation, source)}
    AND json_extract(${operation}.step_json,'$.action') IN (
      json_extract(${source}.step_json,'$.action'),
      replace(json_extract(${source}.step_json,'$.action'),'.add','.remove')
    )
    AND ${operation}.fence>${source}.fence`;
}

export async function sourceGrant(db: D1Database, workspaceId: string, operationId: string) {
  return db.prepare(`SELECT o.* FROM execution_operations o WHERE o.workspace_id=? AND o.id=? AND o.state='verified'
    AND EXISTS(SELECT 1 FROM execution_verifications v WHERE v.workspace_id=o.workspace_id
      AND v.operation_id=o.id AND v.state='verified')`).bind(workspaceId, operationId).first<Operation>();
}

export async function newerGrant(db: D1Database, source: Operation) {
  // A newly applied grant also blocks an old review's removal while its own
  // independent workflow verification is still pending.
  return db.prepare(`SELECT 1 FROM execution_operations s
    JOIN execution_operations o ON o.workspace_id=s.workspace_id AND o.resource=s.resource
    JOIN execution_verifications v ON v.workspace_id=o.workspace_id AND v.operation_id=o.id
    WHERE s.workspace_id=? AND s.id=? AND o.fence>s.fence AND o.state IN ('effect_verified','verified')
    AND v.state IN ('effect_verified','verified') AND ${sameAccessScope('o','s')}
    AND json_extract(o.step_json,'$.action')=json_extract(s.step_json,'$.action') LIMIT 1`)
    .bind(source.workspace_id, source.id).first();
}
