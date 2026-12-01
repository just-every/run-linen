import { hashToken } from '../../platform/crypto'
import { ApiError, id, now } from '../../platform/http'
import { createLifecycle, type LifecycleSourceGuard } from '../work/lifecycle'
import { amendLifecycle } from '../work/lifecycle-amend'
import { upsertPerson } from '../work/resources'
import { check, connection, current, revision, type ConnectionContext } from './core'
import { readWillowRoster, type WillowRow } from './willow-roster'

type Plan = { id: string; person_id: string; kind: 'join' | 'leave'; effective_at: string; revision: number; cancelled_at: string | null }
type Person = { id: string; source_id: string; active: number; merged_into: string | null }

const selectedSource = `
  FROM workspace_settings s
  JOIN connections c ON c.workspace_id=s.workspace_id AND c.id=json_extract(s.settings_json,'$.hrSourceConnectionId')
  JOIN connection_validations v ON v.workspace_id=c.workspace_id AND v.connection_id=c.id AND v.connection_revision=c.revision
  WHERE s.workspace_id=? AND c.provider='willow' AND c.status='active' AND v.state='active'
    AND c.secret_ciphertext IS NOT NULL AND COALESCE(json_extract(s.settings_json,'$.executionHeld'),0)=0
`

export async function verifyWillowConnection(ctx: ConnectionContext, row: WillowRow) {
  const { employees } = await readWillowRoster(ctx, row)
  return { readResource: 'employee roster', recordsRead: employees.size }
}

export async function syncWillow(ctx: ConnectionContext, connectionId?: string, rev?: unknown) {
  const { env: { DB: db }, principal: { workspaceId: workspace, userId: owner } } = ctx
  if (connectionId !== undefined) await connection(ctx, connectionId, revision(rev))
  const source = await db.prepare('SELECT c.id,c.config_json,c.secret_ciphertext,c.revision ' + selectedSource)
    .bind(workspace).first<WillowRow>()
  if (connectionId !== undefined) {
    check(source?.id === connectionId && source.revision === rev, 'willow_source_not_current')
  }
  if (!source) return null
  await current(ctx)
  // One roster read and its effects at a time, including across scheduled and manual runs.
  const lease = 'willow-sync:' + workspace
  const holder = id(), start = now()
  const acquired = await db.prepare(`
    INSERT INTO platform_scheduler_leases(name,holder,expires_at) VALUES(?,?,?)
    ON CONFLICT(name) DO UPDATE SET holder=excluded.holder,expires_at=excluded.expires_at
    WHERE platform_scheduler_leases.expires_at<=?
  `).bind(lease, holder, new Date(Date.now() + 900_000).toISOString(), start).run()
  if (!acquired.meta.changes) {
    if (connectionId !== undefined) throw new ApiError(409, 'willow_sync_running', 'A Willow sync is already running')
    return null
  }
  try {
    const fenceSql = `EXISTS (SELECT 1 ${selectedSource} AND c.id=? AND c.revision=?)
      AND EXISTS (SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value='owner')
      AND EXISTS (SELECT 1 FROM platform_scheduler_leases WHERE name=? AND holder=? AND expires_at>?)`
    const fenceBindings = () => [workspace, source.id, source.revision, workspace, owner, lease, holder, now()]
    const assertFence = async () => {
      check(await db.prepare('SELECT 1 WHERE ' + fenceSql).bind(...fenceBindings()).first(), 'willow_source_not_current')
    }
    await assertFence()
    const { employees, cutoff, timezone } = await readWillowRoster(ctx, source)
    await assertFence()
    const { rosterUrl, idPath } = JSON.parse(source.config_json)
    // Replacing the endpoint or external identifier mapping cannot reuse another source's people.
    const peopleSource = `willow:${source.id}:${await hashToken(JSON.stringify([new URL(rosterUrl).href, idPath]))}`
    const people = new Map((await db.prepare('SELECT id,source_id,active,merged_into FROM work_people WHERE workspace_id=? AND source=?')
      .bind(workspace, peopleSource).all<Person>()).results.map(p => [p.source_id, p]))
    const plans = new Map((await db.prepare("SELECT id,person_id,kind,effective_at,revision,cancelled_at FROM work_lifecycle WHERE workspace_id=? AND source=? AND kind IN ('join','leave')")
      .bind(workspace, source.id).all<Plan>()).results.map(p => [p.person_id + ':' + p.kind, p]))
    const result = { recordsRead: employees.size, onboarded: 0, rescheduled: 0, offboarded: 0, needsReview: 0 }
    for (const employee of employees.values()) {
      const linked = people.get(employee.sourceId)
      const join = linked && plans.get(linked.id + ':join')
      const leave = linked && plans.get(linked.id + ':leave')
      const startJoin = !join && !leave && employee.start >= cutoff && (!employee.end || employee.end > start)
      const startLeave = !leave && employee.end && employee.end >= cutoff
      const reschedule = join && !join.cancelled_at && (!employee.end || employee.end > start) && join.effective_at !== employee.start
      if (leave && !leave.cancelled_at && leave.effective_at !== employee.end) result.needsReview++
      if (!startJoin && !startLeave && !reschedule) continue
      if (linked && (!linked.active || linked.merged_into)) {
        result.needsReview++
        continue
      }
      const sourceGuard = (personId: string | null): LifecycleSourceGuard => key => db.prepare(`
        INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN ${fenceSql}
          AND NOT EXISTS(SELECT 1 FROM work_erasure WHERE workspace_id=? AND person_id IN (?,?))
          AND (? IS NULL OR EXISTS(SELECT 1 FROM work_people
            WHERE workspace_id=? AND id=? AND active=1 AND merged_into IS NULL AND source=? AND source_id=?))
        THEN 1 ELSE 0 END)
      `).bind(key, ...fenceBindings(), workspace, `${peopleSource}:${employee.sourceId}`, personId,
        personId, workspace, personId, peopleSource, employee.sourceId)
      try {
        const person = linked ?? (await upsertPerson(ctx, {
          source: peopleSource, sourceId: employee.sourceId, name: employee.name,
          effectiveAt: employee.start, observedAt: start,
        }, sourceGuard(null))) as Person | null
        check(person, 'willow_person_unavailable')
        const guard = sourceGuard(person.id)
        if (reschedule) {
          await amendLifecycle(ctx, join.id, join.revision, employee.start, false, guard)
          result.rescheduled++
        }
        const input = { personId: person.id, timezone, source: source.id, ownerId: owner,
          retained: [], added: [], removed: [], deviceIds: [] }
        if (startJoin) {
          await createLifecycle(ctx, { ...input, kind: 'join', effectiveAt: employee.start, sourceRevision: 1 }, guard)
          result.onboarded++
        }
        if (startLeave) {
          await createLifecycle(ctx, { ...input, kind: 'leave', effectiveAt: employee.end!, sourceRevision: 2 }, guard)
          result.offboarded++
        }
      } catch (error) {
        await assertFence()
        if (!(error instanceof ApiError)) throw error
        result.needsReview++
      }
    }
    await assertFence()
    return result
  } finally {
    await db.prepare('DELETE FROM platform_scheduler_leases WHERE name=? AND holder=?').bind(lease, holder).run()
  }
}
