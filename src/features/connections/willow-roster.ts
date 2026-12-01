import { decryptSecret } from '../../platform/crypto'
import { willowDate, willowPointer, willowRosterUrl, willowTimezone } from '../../platform/willow-config'
import { effectiveInstant } from '../work/lifecycle'
import { localLifecycleDate } from '../work/lifecycle-tasks'
import { check, request, safeJson, type ConnectionContext } from './core'

type WillowConfig = {
  rosterUrl: string
  itemsPath: string
  idPath: string
  namePath: string
  startPath: string
  endPath: string
  nextPath?: string
  cursorParam?: string
  timezone: string
  effectiveFrom: string
}

export type WillowRow = { id: string; revision: number; config_json: string; secret_ciphertext: string | null }
type Employee = { sourceId: string; name: string; start: string; end: string | null }

function atPointer(value: unknown, path: string): unknown {
  if (!path) return value
  for (const part of path.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function employmentDate(value: unknown, timezone: string) {
  if (willowDate(value)) return localLifecycleDate(value, timezone)
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && willowDate(value.slice(0, 10)),
    'willow_date_invalid', 502)
  return effectiveInstant(value, timezone)
}

function employee(value: unknown, config: WillowConfig): Employee {
  const sourceId = atPointer(value, config.idPath)
  const name = atPointer(value, config.namePath)
  const start = atPointer(value, config.startPath)
  const end = atPointer(value, config.endPath)
  const stableId = typeof sourceId === 'number' && Number.isSafeInteger(sourceId) ? String(sourceId) : sourceId
  check(typeof stableId === 'string' && stableId.trim() === stableId && stableId.length > 0 && stableId.length <= 200 &&
    typeof name === 'string' && name.trim() && name.length <= 200, 'willow_roster_mapping', 502)
  const dates = { start: employmentDate(start, config.timezone), end: end === null ? null : employmentDate(end, config.timezone) }
  check(!dates.end || dates.end >= dates.start, 'willow_date_order', 502)
  return { sourceId: stableId, name: name.trim(), ...dates }
}

/** Read only the owner's exact roster endpoint. A cursor can change one query parameter only. */
export async function readWillowRoster(ctx: ConnectionContext, row: WillowRow) {
  const config = JSON.parse(row.config_json) as WillowConfig
  check(willowRosterUrl(config.rosterUrl) && willowTimezone(config.timezone) && willowDate(config.effectiveFrom) &&
    [config.itemsPath, config.idPath, config.namePath, config.startPath, config.endPath].every(willowPointer) &&
    [config.idPath, config.namePath, config.startPath, config.endPath].every(Boolean) &&
    Boolean(config.nextPath) === Boolean(config.cursorParam), 'willow_mapping_required', 422)
  check(row.secret_ciphertext, 'credential_required', 422)
  let token: string
  try { token = await decryptSecret(ctx.env.ENCRYPTION_KEY, row.secret_ciphertext) } catch { check(false, 'credential_invalid', 422) }
  check(/^[\x21-\x7e]{1,2000}$/.test(token), 'credential_invalid', 422)
  const url = new URL(config.rosterUrl)
  const cutoff = localLifecycleDate(config.effectiveFrom, config.timezone)
  const employees = new Map<string, Employee>()
  const cursors = new Set<string>()
  // Complete and validate the bounded read before any person or plan is changed.
  for (let page = 0; page < 10; page++) {
    const body = await safeJson(await request(url.href, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'cache-control': 'no-cache' },
    }))
    const items = atPointer(body, config.itemsPath)
    check(Array.isArray(items), 'willow_roster_mapping', 502)
    check(employees.size + items.length <= 500, 'willow_roster_limit', 502)
    for (const item of items) {
      const person = employee(item, config)
      check(!employees.has(person.sourceId), 'willow_duplicate_id', 502)
      employees.set(person.sourceId, person)
    }
    const next = config.nextPath ? atPointer(body, config.nextPath) : null
    if (next === null || next === '') return { employees, cutoff, timezone: config.timezone }
    check(typeof next === 'string' && next.length <= 1000 && !cursors.has(next), 'willow_cursor_invalid', 502)
    cursors.add(next)
    url.searchParams.set(config.cursorParam!, next)
  }
  check(false, 'willow_roster_limit', 502)
}
