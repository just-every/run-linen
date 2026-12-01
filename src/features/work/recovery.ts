import { ApiError, id } from '../../platform/http';
import { assertCloseable } from './catalog-tasks';
import type { WorkContext, WorkRecord } from './core';
import { closeResolution, resolutionCodes } from './desk-fields';
import { workReadSql } from './department-spaces';
import { workReadable, workTransitionAllowed } from './scope';

const actions = ['ask', 'works', 'still_broken'] as const;
export type RecoveryAction = typeof actions[number];
type Recovery = {
  state: 'pending' | 'employee_confirmed' | 'still_broken';
  employeeId: string;
  at: string;
  resolutionCode?: string;
};

// An unavailable connection still represents a configured check. Employee feedback cannot bypass it.
const machineCheck = `(
  EXISTS(SELECT 1 FROM execution_plans p, json_each(p.steps_json) step
    WHERE p.workspace_id=w.workspace_id AND p.work_id=w.id AND p.context_type='work'
    AND json_extract(step.value,'$.verifierConnectionId') <> '')
  OR EXISTS(SELECT 1 FROM work_obligations o JOIN execution_operations op
    ON op.workspace_id=o.workspace_id AND op.id=o.operation_id
    WHERE o.workspace_id=w.workspace_id AND o.work_id=w.id
    AND json_extract(op.step_json,'$.verifierConnectionId') <> '')
  OR EXISTS(SELECT 1 FROM work_fulfilments f JOIN work_catalog c ON c.workspace_id=f.workspace_id AND c.id=f.catalog_id
    JOIN execution_grants g ON g.workspace_id=f.workspace_id AND g.local_beneficiary_id=f.beneficiary_id AND g.target=c.target
    WHERE f.workspace_id=w.workspace_id AND f.work_id=w.id
    AND g.action=CASE c.kind WHEN 'access' THEN 'group.add' WHEN 'software' THEN 'license.add' END
    AND json_extract(g.conditions_json,'$.verifierConnectionId') <> ''
    AND NOT EXISTS(SELECT 1 FROM execution_grant_revocations r WHERE r.workspace_id=g.workspace_id AND r.grant_id=g.id AND r.version=g.version)
    AND NOT EXISTS(SELECT 1 FROM execution_grants n WHERE n.workspace_id=g.workspace_id AND n.id=g.id AND n.version>g.version))
)`;
const employeeCanRead = `EXISTS(SELECT 1 FROM memberships m WHERE m.workspace_id=w.workspace_id
  AND m.user_id=w.beneficiary_id AND m.active=1 AND ${workReadSql('w','m',false)}
  AND (w.pending_person_id IS NULL OR EXISTS(
    SELECT 1 FROM work_pending_people h JOIN work_people p ON p.workspace_id=h.workspace_id AND p.id=h.id
    WHERE h.workspace_id=w.workspace_id AND h.id=w.pending_person_id AND h.state='bound'
    AND p.member_id=m.user_id AND p.binding_id IS NOT NULL AND p.active=1 AND p.merged_into IS NULL))
  AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=m.workspace_id AND e.person_id=m.user_id)
  AND NOT EXISTS(SELECT 1 FROM platform_identity_erasures e WHERE e.workspace_id=m.workspace_id AND e.user_id=m.user_id))`;

export function recoveryAction(value: unknown): RecoveryAction {
  if (actions.includes(value as RecoveryAction)) return value as RecoveryAction;
  throw new ApiError(422, 'recovery_action', 'Choose a recovery action');
}

function currentRecovery(work: WorkRecord): Recovery | null {
  if (!work.recovery_json) return null;
  const recovery = JSON.parse(work.recovery_json) as Recovery | null;
  if (!recovery || recovery.employeeId !== work.beneficiary_id || work.merged_into) return null;
  if (recovery.state === 'pending' && work.state === 'paused' && recovery.at === work.paused_at) return recovery;
  if (recovery.state === 'employee_confirmed' && work.state === 'closed' && recovery.at === work.closed_at) return recovery;
  if (recovery.state === 'still_broken' && work.state === 'open') return recovery;
  return null;
}

async function recoveryFacts(ctx: WorkContext, work: WorkRecord) {
  return ctx.env.DB.prepare(`SELECT ${machineCheck} machine_check, ${employeeCanRead} employee_can_read
    FROM work_records w WHERE w.workspace_id=? AND w.id=? AND w.revision=?`)
    .bind(ctx.principal.workspaceId, work.id, work.revision)
    .first<{ machine_check: number; employee_can_read: number }>();
}

export async function recoveryView(ctx: WorkContext, work: WorkRecord) {
  const current = currentRecovery(work);
  const isEmployee = ctx.principal.userId === work.beneficiary_id && workReadable({ ...ctx.principal, departmentRoles: [] }, work);
  const canReport = isEmployee && !work.merged_into && (current?.state === 'pending' || work.state === 'closed');
  let canAsk = false;
  let codes: string[] = [];
  if (work.state === 'open' && !work.merged_into && workTransitionAllowed(ctx.principal, work, 'pause')) {
    const facts = await recoveryFacts(ctx, work);
    canAsk = Boolean(facts?.employee_can_read && !facts.machine_check);
    if (canAsk && work.kind === 'incident') codes = (await resolutionCodes(ctx)).codes;
  }
  return { state: current?.state ?? null, canAsk, canConfirm: canReport && current?.state === 'pending', canReport, codes };
}

export async function prepareRecovery(ctx: WorkContext, work: WorkRecord, action: RecoveryAction, at: string, code: unknown) {
  const current = currentRecovery(work);
  if (action === 'ask') {
    if (!workTransitionAllowed(ctx.principal, work, 'pause'))
      throw new ApiError(403, 'ticket_transition', 'Only the ticket’s service team can request recovery confirmation');
    if (work.state !== 'open' || work.merged_into)
      throw new ApiError(409, 'recovery_unavailable', 'This ticket is unavailable for recovery confirmation');
  } else {
    if (ctx.principal.userId !== work.beneficiary_id || !workReadable({ ...ctx.principal, departmentRoles: [] }, work))
      throw new ApiError(403, 'recovery_employee_only', 'Only the affected employee can answer');
    if (work.merged_into || (current?.state !== 'pending' && (action === 'works' || work.state !== 'closed')))
      throw new ApiError(409, 'recovery_unavailable', 'There is no current recovery check to answer');
  }

  const facts = await recoveryFacts(ctx, work);
  if (!facts?.employee_can_read) throw new ApiError(409, 'recovery_employee_unavailable', 'The affected employee needs access to this ticket');
  if (action !== 'still_broken' && facts.machine_check)
    throw new ApiError(409, 'machine_check_configured', 'Use the configured machine check to verify recovery');

  const command = action === 'ask' ? 'pause' : action === 'works' ? 'close' : 'reopen';
  const state = action === 'ask' ? 'pending' : action === 'works' ? 'employee_confirmed' : 'still_broken';
  const reason = action === 'ask' ? 'Can you work again? Please confirm whether the fix worked.'
    : action === 'works' ? 'Employee confirmed recovery.' : 'Employee reported that the issue is still broken.';
  if (action === 'ask') {
    await assertCloseable(ctx, work.id);
    // Validate the team's close fields and code before asking the employee to act.
    await closeResolution(ctx, work, code, reason, at);
  }
  const row: Recovery = { state, employeeId: work.beneficiary_id, at,
    ...(action === 'ask' && typeof code === 'string' && code.trim() ? { resolutionCode: code.trim() } : {}) };

  const db = ctx.env.DB, guard = id(), w = ctx.principal.workspaceId;
  const fence = db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN EXISTS(
    SELECT 1 FROM work_records w WHERE w.workspace_id=? AND w.id=? AND w.beneficiary_id=?
    AND ${employeeCanRead} ${action === 'still_broken' ? '' : `AND NOT ${machineCheck}`}
    ) THEN 1 ELSE 0 END)`).bind(guard, w, work.id, work.beneficiary_id);
  return { command, reason, row, previous: current?.state ?? null, resolutionCode: action === 'works' ? current?.resolutionCode : undefined,
    guards: [fence, db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard)] };
}
