import type { Action, Operation, Step } from '../execution/types';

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

// A later observed state of this exact provider resource supersedes the grant.
export function laterAccessEvidence(operation: string, verification: string, source: string, observed: string) {
  return `${operation}.workspace_id=${source}.workspace_id
    AND ${operation}.resource=${source}.resource
    AND ${operation}.state='verified'
    AND ${verification}.state='verified'
    AND ${sameAccessScope(operation, source)}
    AND json_extract(${operation}.step_json,'$.action') IN (
      json_extract(${source}.step_json,'$.action'),
      replace(json_extract(${source}.step_json,'$.action'),'.add','.remove')
    )
    AND (${verification}.observed_at,${operation}.created_at,${operation}.id)>
      (${observed}.observed_at,${source}.created_at,${source}.id)`;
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
    WHERE s.workspace_id=? AND s.id=? AND o.id<>s.id AND o.state IN ('effect_verified','verified')
    AND v.state IN ('effect_verified','verified') AND ${sameAccessScope('o','s')}
    AND json_extract(o.step_json,'$.action')=json_extract(s.step_json,'$.action')
    AND v.observed_at>(SELECT max(e.observed_at) FROM execution_verifications e
      WHERE e.workspace_id=s.workspace_id AND e.operation_id=s.id AND e.state='verified') LIMIT 1`)
    .bind(source.workspace_id, source.id).first();
}
