import { now } from '../../platform/http';
import type { WorkContext, WorkRecord } from './core';
import { checkFulfilmentReadiness } from './fulfilment-readiness';
import { obligationHistory } from './work-history';

// Older obligations have no catalog_id. Their request, kind and target identify the recorded step.
export const softwareDutyMatch = `o.workspace_id=f.workspace_id AND o.work_id=f.work_id AND o.beneficiary_id=f.beneficiary_id
  AND o.kind='access.grant' AND o.lifecycle_id IS NULL AND o.target=c.target AND (o.catalog_id IS NULL OR o.catalog_id=c.id)`;

const hasFreeSeat = `(SELECT COUNT(*) FROM work_catalog_reservations r
  WHERE r.workspace_id=c.workspace_id AND r.catalog_id=c.id AND r.released_at IS NULL)<c.capacity`;
const waitingDuty = `o.state IN ('pending','blocked') AND o.operation_id IS NULL
  AND COALESCE(o.last_error,'') NOT LIKE 'Restored held obligation%'`;

/** Reservation candidates are existing fulfilments, ordered by when Linen recorded them. */
export async function reserveSoftwareSeats(ctx: WorkContext, catalogId: string | null = null) {
  const { DB: db } = ctx.env, w = ctx.principal.workspaceId;
  const candidates = (await db.prepare(`SELECT t.*, f.id fulfilment_id, f.revision fulfilment_revision,
      c.id catalog_id, c.revision catalog_revision, o.id obligation_id, o.revision obligation_revision, o.state obligation_state
    FROM work_fulfilments f
    JOIN work_catalog c ON c.workspace_id=f.workspace_id AND c.id=f.catalog_id
    JOIN work_records t ON t.workspace_id=f.workspace_id AND t.id=f.work_id
    JOIN work_obligations o ON ${softwareDutyMatch}
    WHERE f.workspace_id=? AND (? IS NULL OR c.id=?) AND c.kind='software' AND ${hasFreeSeat}
      AND t.state NOT IN ('closed','cancelled','paused') AND t.beneficiary_id=f.beneficiary_id
      AND (f.expires_at IS NULL OR f.expires_at>?) AND ${waitingDuty}
      AND NOT EXISTS(SELECT 1 FROM work_catalog_reservations r WHERE r.workspace_id=f.workspace_id
        AND r.catalog_id=f.catalog_id AND r.work_id=f.work_id)
    ORDER BY o.due_at,f.rowid`).bind(w, catalogId, catalogId, now()).all<WorkRecord & {
      fulfilment_id: string; fulfilment_revision: number; catalog_id: string; catalog_revision: number;
      obligation_id: string; obligation_revision: number; obligation_state: string;
    }>()).results;

  for (const candidate of candidates) {
    const gate = await checkFulfilmentReadiness(ctx, candidate, candidate.catalog_id, 'allocation');
    if (!gate.ready) continue;
    const at = now();
    await db.batch([
      // A concurrent sweep can pick the same candidate. The unique reservation and the live
      // capacity count in this write make both a replay and a race safe.
      db.prepare(`INSERT OR IGNORE INTO work_catalog_reservations(workspace_id,catalog_id,work_id,beneficiary_id,created_at)
        SELECT f.workspace_id,c.id,f.work_id,f.beneficiary_id,? FROM work_fulfilments f
        JOIN work_catalog c ON c.workspace_id=f.workspace_id AND c.id=f.catalog_id
        JOIN work_records t ON t.workspace_id=f.workspace_id AND t.id=f.work_id
        JOIN work_obligations o ON ${softwareDutyMatch}
        WHERE f.workspace_id=? AND f.id=? AND f.revision=? AND c.revision=? AND c.kind='software'
          AND t.revision=? AND t.state NOT IN ('closed','cancelled','paused') AND t.beneficiary_id=f.beneficiary_id
          AND o.id=? AND o.revision=? AND ${waitingDuty} AND (f.expires_at IS NULL OR f.expires_at>?) AND ${hasFreeSeat}
          AND EXISTS(SELECT 1 FROM memberships m WHERE m.workspace_id=f.workspace_id AND m.user_id=f.beneficiary_id AND m.active=1)
          AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=f.workspace_id AND e.person_id=f.beneficiary_id)
          AND NOT EXISTS(SELECT 1 FROM work_people p WHERE p.workspace_id=f.workspace_id AND p.member_id=f.beneficiary_id AND (p.active=0 OR p.merged_into IS NOT NULL))
          AND NOT EXISTS(SELECT 1 FROM work_fulfilment_amendments a WHERE a.workspace_id=f.workspace_id AND a.work_id=f.work_id AND a.state='prepared')`)
        .bind(at, w, candidate.fulfilment_id, candidate.fulfilment_revision, candidate.catalog_revision,
          candidate.revision, candidate.obligation_id, candidate.obligation_revision, at),
      db.prepare("UPDATE work_obligations SET state='pending',last_error=NULL,revision=revision+1 WHERE workspace_id=? AND id=? AND changes()=1")
        .bind(w, candidate.obligation_id),
      obligationHistory(ctx, { id: candidate.obligation_id, work_id: candidate.id, beneficiary_id: candidate.beneficiary_id },
        'work.obligation_changed', { state: candidate.obligation_state }, { state: 'pending' }, at),
      db.prepare('UPDATE work_records SET updated_at=? WHERE workspace_id=? AND id=? AND changes()=1').bind(at, w, candidate.id),
    ]);
  }
}

/** A cancelled or waived software reservation is reusable only before any execution was recorded. */
export const softwareSeatHasExecution = `(
  EXISTS(SELECT 1 FROM work_obligations o WHERE o.workspace_id=r.workspace_id AND o.work_id=r.work_id
    AND o.kind='access.grant' AND o.target=c.target AND (o.operation_id IS NOT NULL OR o.state IN ('executing','unknown','verified')))
  OR EXISTS(SELECT 1 FROM execution_plans p JOIN execution_operations e ON e.workspace_id=p.workspace_id AND e.plan_id=p.id
    WHERE p.workspace_id=r.workspace_id AND p.context_type='work' AND p.work_id=r.work_id AND e.parent_id='initial'
      AND json_extract(e.step_json,'$.target')=c.target AND json_extract(e.step_json,'$.action') IN ('license.add','group.add'))
)`;
