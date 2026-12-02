import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Env } from '../../platform/types'
import { id, now } from '../../platform/http'

interface FirstDesk {
  company_name: string
  public_email: string | null
  public_website: string | null
  request_types: string
}

const installer = 'linen-installer'

function text(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw Error(`company.${field} must be text of at most ${limit} characters`)
  }
  return value.trim()
}

function mailbox(value: unknown): string | null {
  if (value === undefined) return null
  const email = text(value, 'supportEmail or email', 320)
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email)) throw Error('company.supportEmail or email must be a plain mailbox')
  return email
}

export function publicWebsite(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const url = new URL(text(value, 'website', 330))
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error('company.website must be an HTTP or HTTPS address')
  }
  return url.href
}

function requestNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) throw Error('company.requestTypes must be a list of at most 50 named entries')
  return [...new Set(value.map((item, index) => text(item?.name, `requestTypes[${index}].name`, 160)))]
}

export async function applyFirstDesk({ DB }: Env, content: FirstRunContent) {
  if (await DB.prepare(`SELECT 1 FROM linen_first_desk UNION ALL SELECT 1 FROM bootstrap_lock
    UNION ALL SELECT 1 FROM workspaces UNION ALL SELECT 1 FROM users UNION ALL SELECT 1 FROM platform_first_run LIMIT 1`).first()) return
  const name = text(content.name, 'name', 120)
  const email = mailbox(content.supportEmail ?? content.email)
  const url = publicWebsite(content.website)
  const requests = requestNames(content.requestTypes)
  // Check again at the write so an owner claim or another isolate can win safely.
  await DB.prepare(`INSERT INTO linen_first_desk (singleton,company_name,public_email,public_website,request_types,applied_at)
    SELECT 1,?,?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM bootstrap_lock UNION ALL SELECT 1 FROM workspaces UNION ALL SELECT 1 FROM users UNION ALL SELECT 1 FROM platform_first_run
    ) ON CONFLICT(singleton) DO NOTHING`).bind(name, email, url, JSON.stringify(requests), now()).run()
}

export async function readFirstDesk(env: Env): Promise<FirstDesk | null> {
  if (env.RER_DEMO === '1') return null
  // Native auth also serves stores from before the first desk migration.
  // The configured installer still requires the migration in applyFirstDesk.
  if (!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='linen_first_desk'").first()) return null
  return env.DB.prepare('SELECT company_name,public_email,public_website,request_types FROM linen_first_desk WHERE singleton=1').first<FirstDesk>()
}

/** In the native owner claim's transaction, initialize the new owner's manual request catalog. */
export function firstDeskStatements(db: D1Database, desk: FirstDesk | null, workspaceId: string, ownerId: string, at: string) {
  if (!desk) return []
  const names = JSON.parse(desk.request_types) as string[]
  const items = JSON.stringify(names.map(name => ({ id: id(), auditId: id(), name })))
  return [
    db.prepare(`INSERT INTO work_catalog (id,workspace_id,name,kind,target,owner_id)
      SELECT value->>'id', ?, value->>'name', 'service', 'request:' || (value->>'id'), ? FROM json_each(?)`)
      .bind(workspaceId, ownerId, items),
    db.prepare(`INSERT INTO audit_events
      SELECT value->>'auditId', ?, ?, 'catalog.created', value->>'id', '{"revision":1,"source":"first_run"}', ?
      FROM json_each(?)`).bind(workspaceId, installer, at, items),
    db.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)').bind(
      id(), workspaceId, installer, 'first_run.desk.opened', workspaceId,
      JSON.stringify({ requestTypes: names.length, contact: desk.public_email ? 'email' : desk.public_website ? 'website' : null }), at,
    ),
  ]
}
