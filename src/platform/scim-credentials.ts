import type { Context, Hono } from 'hono'
import { nativeStore } from './base-auth/store'
import { hashToken, token } from './crypto'
import { ApiError, auditStatement, jsonBody, requireRole } from './http'
import { platformAdmissionGuard } from './privacy'
import type { AppEnv } from './types'

export const scimBase = '/api/scim/v2'
const currentGrant = `SELECT g.issuer_id,u.email,g.allow_agents FROM platform_scim_credentials g
  JOIN memberships m ON m.workspace_id=g.workspace_id AND m.user_id=g.issuer_id
  JOIN platform_auth_versions v ON v.user_id=g.issuer_id AND v.version=g.issuer_version
  JOIN users u ON u.id=g.issuer_id
  WHERE g.workspace_id=? AND m.active=1 AND EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value='owner')`

async function ownerFence(c: Context<AppEnv>) {
  const store = nativeStore(c.env)
  const at = Date.now()
  const actor = await store.getSession(c.req.raw, { now: at })
  if (actor?.operator.role !== 'owner') throw new ApiError(403, 'forbidden', 'Current workspace owner required')
  return store.actorFence(actor, at)
}

export async function scimAuthority(c: Context<AppEnv>, workspaceId: string) {
  const raw = /^Bearer (linen_scim_[a-f0-9-]{72})$/i.exec(c.req.header('Authorization') ?? '')?.[1]
  const denied = () => new ApiError(401, 'scim_unauthorized', 'A current workspace SCIM credential is required')
  if (!raw) throw denied()
  const hash = await hashToken(raw)
  const { DB: db } = c.env
  const grant = await db.prepare(currentGrant + ' AND g.secret_hash=?').bind(workspaceId, hash)
    .first<{ issuer_id: string; email: string; allow_agents: number }>()
  if (!grant) throw denied()
  const admission = await platformAdmissionGuard(db, workspaceId, grant.issuer_id, grant.email)
  const sql = `EXISTS(${currentGrant} AND g.secret_hash=? AND g.issuer_id=? AND u.email=?) AND ${admission.sql}`
  const bindings = [workspaceId, hash, grant.issuer_id, grant.email, ...admission.bindings]
  const check = async () => {
    if (!await db.prepare('SELECT 1 WHERE ' + sql).bind(...bindings).first()) throw denied()
  }
  await check()
  c.set('principal', { workspaceId, userId: grant.issuer_id, roles: [] })
  return { allowAgents: grant.allow_agents === 1, sql, bindings, check }
}

export function registerScimCredentialRoutes(app: Hono<AppEnv>) {
  app.use('/scim-credential', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.get('/scim-credential', async c => {
    const { workspaceId } = requireRole(c, 'owner')
    const grant = await c.env.DB.prepare(currentGrant).bind(workspaceId).first<{ allow_agents: number }>()
    return c.json({
      path: `${scimBase}/${workspaceId}`,
      grant: grant ? { allowAgents: grant.allow_agents === 1 } : null,
    })
  })
  app.post('/scim-credential', async c => {
    const { workspaceId, userId } = requireRole(c, 'owner')
    const { allowAgents = false } = await jsonBody(c)
    if (typeof allowAgents !== 'boolean') throw new ApiError(400, 'invalid_field', 'allowAgents must be a boolean')
    const secret = 'linen_scim_' + token()
    const owner = await ownerFence(c)
    const [saved] = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO platform_scim_credentials
        SELECT ?,user_id,version,?,? FROM platform_auth_versions WHERE user_id=? AND ${owner.sql}
        ON CONFLICT(workspace_id) DO UPDATE SET issuer_id=excluded.issuer_id,issuer_version=excluded.issuer_version,
        secret_hash=excluded.secret_hash,allow_agents=excluded.allow_agents`)
        .bind(workspaceId, await hashToken(secret), Number(allowAgents), userId, ...owner.args),
      auditStatement(c, 'scim.credential_issued', workspaceId, { allowAgents }, true),
    ])
    if (!saved.meta.changes) throw new ApiError(403, 'forbidden', 'Current workspace owner required')
    return c.json({ secret }, 201)
  })
  app.delete('/scim-credential', async c => {
    const { workspaceId } = requireRole(c, 'owner')
    const owner = await ownerFence(c)
    const [, , current] = await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM platform_scim_credentials WHERE workspace_id=? AND ' + owner.sql)
        .bind(workspaceId, ...owner.args),
      auditStatement(c, 'scim.credential_revoked', workspaceId, {}, true),
      c.env.DB.prepare('SELECT 1 WHERE ' + owner.sql).bind(...owner.args),
    ])
    if (!current.results.length) throw new ApiError(403, 'forbidden', 'Current workspace owner required')
    return c.json({ revoked: true })
  })
}
