import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { ApiError, auditStatement, id, jsonBody, now, requiredString } from './http'
import { assertPlatformAdmission, platformAdmissionGuard } from './privacy'
import { scimAuthority, scimBase } from './scim-credentials'
import type { AppEnv } from './types'

const userSchema = 'urn:ietf:params:scim:schemas:core:2.0:User'
const patchSchema = 'urn:ietf:params:scim:api:messages:2.0:PatchOp'
const listSchema = 'urn:ietf:params:scim:api:messages:2.0:ListResponse'
const errorSchema = 'urn:ietf:params:scim:api:messages:2.0:Error'
const contentType = { 'Content-Type': 'application/scim+json' }
const requester = '["employee"]'
const agent = '["operator"]'
const manageable = `m.roles_json IN ('${requester}','${agent}') AND NOT EXISTS(
  SELECT 1 FROM memberships other WHERE other.user_id=m.user_id AND other.workspace_id<>m.workspace_id
)`
const managedUsers = `FROM platform_scim_users s
  JOIN memberships m ON m.workspace_id=s.workspace_id AND m.user_id=s.user_id
  JOIN users u ON u.id=s.user_id
  WHERE s.workspace_id=? AND ${manageable}`
const fields = 'u.id,u.email,u.name,u.created_at,m.active,m.roles_json,s.external_id'

type ScimUser = {
  id: string
  email: string
  name: string
  created_at: string
  active: number
  roles_json: string
  external_id: string | null
}

function resource(c: Context<AppEnv>, workspace: string, user: ScimUser) {
  const location = new URL(`${scimBase}/${workspace}/Users/${user.id}`, c.req.url).href
  return {
    schemas: [userSchema], id: user.id, ...(user.external_id === null ? {} : { externalId: user.external_id }),
    userName: user.email, displayName: user.name, active: !!user.active,
    emails: [{ value: user.email, primary: true }],
    roles: [{ value: user.roles_json === agent ? 'agent' : 'requester' }],
    meta: { resourceType: 'User', created: user.created_at, location },
  }
}

function invalid(detail: string) {
  return new ApiError(400, 'invalidValue', detail)
}

function conflict() {
  return new ApiError(409, 'uniqueness', 'The userName or externalId is already in use')
}

function missing() {
  return new ApiError(404, 'not_found', 'SCIM user not found')
}

function validateSchema(body: Record<string, unknown>, expected: string) {
  if (body.schemas !== undefined && (!Array.isArray(body.schemas) || !body.schemas.includes(expected))) {
    throw invalid('The expected SCIM schema is required')
  }
}

function userInput(body: Record<string, unknown>) {
  validateSchema(body, userSchema)
  const email = requiredString(body.userName, 'userName', 320).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('userName must be an email address')
  const name = body.displayName === undefined ? email : requiredString(body.displayName, 'displayName', 120)
  const externalId = body.externalId === undefined ? null : requiredString(body.externalId, 'externalId', 256)
  const active = body.active === undefined ? true : body.active
  if (typeof active !== 'boolean') throw invalid('active must be a boolean')
  const roles = body.roles
  if (roles !== undefined && (!Array.isArray(roles) || roles.length !== 1 ||
    !['requester', 'agent'].includes(roles[0]?.value))) {
    throw invalid('roles must contain one requester or agent value')
  }
  return { email, name, externalId, active, roles: roles?.[0].value === 'agent' ? agent : requester }
}

function pageNumber(value: string | undefined, fallback: number, min: number) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw invalid('Invalid pagination')
  return number
}

function listFilter(filter: string | undefined) {
  if (filter === undefined) return { sql: '', bindings: [] }
  const columns = { username: 'u.email', externalid: 's.external_id', id: 'u.id' } as const
  const match = /^(username|externalid|id)\s+eq\s+("(?:[^"\\]|\\.)*")$/i.exec(filter.trim())
  if (match) {
    const field = match[1].toLowerCase() as keyof typeof columns
    try {
      const value = JSON.parse(match[2]) as string
      return { sql: ` AND ${columns[field]}=?`, bindings: [value] }
    } catch {
      throw new ApiError(400, 'invalidFilter', 'The filter value must be a JSON string')
    }
  }
  throw new ApiError(400, 'invalidFilter', 'Use an equality filter on userName, externalId or id')
}

function patchActive(body: Record<string, unknown>) {
  validateSchema(body, patchSchema)
  const operations = body.Operations
  if (!Array.isArray(operations) || operations.length !== 1) throw invalid('One active replacement is required')
  const operation = operations[0]
  if (typeof operation?.op !== 'string' || operation.op.toLowerCase() !== 'replace') {
    throw invalid('Only replacing active is supported')
  }
  const { path, value } = operation
  if (typeof path === 'string' && path.toLowerCase() === 'active' && typeof value === 'boolean') return value
  if (path === undefined && value && typeof value === 'object' &&
    Object.keys(value).length === 1 && typeof value.active === 'boolean') return value.active
  throw invalid('Replace active with a boolean')
}

export function scimUsersApp() {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.onError((error, c) => {
    if (!(error instanceof ApiError)) {
      console.error('SCIM request failed', error.name)
      return c.json({ schemas: [errorSchema], status: '500', detail: 'Request could not be completed' }, 500, contentType)
    }
    if (error.status === 401) c.header('WWW-Authenticate', 'Bearer')
    const scimType = error.status === 400 ? (error.code === 'invalidFilter' ? 'invalidFilter' : 'invalidValue')
      : error.code === 'uniqueness' ? error.code : undefined
    return c.json({
      schemas: [errorSchema], status: String(error.status), detail: error.message, ...(scimType ? { scimType } : {}),
    }, error.status as ContentfulStatusCode, contentType)
  })
  app.get('/:workspace/Users', async c => {
    const workspace = c.req.param('workspace')
    await scimAuthority(c, workspace)
    const startIndex = pageNumber(c.req.query('startIndex'), 1, 1)
    const count = Math.min(pageNumber(c.req.query('count'), 100, 0), 100)
    const filter = listFilter(c.req.query('filter'))
    const db = c.env.DB
    const [total, page] = await db.batch<ScimUser & { total: number }>([
      db.prepare('SELECT COUNT(*) AS total ' + managedUsers + filter.sql).bind(workspace, ...filter.bindings),
      db.prepare(`SELECT ${fields} ${managedUsers}${filter.sql} ORDER BY u.id LIMIT ? OFFSET ?`)
        .bind(workspace, ...filter.bindings, count, startIndex - 1),
    ])
    return c.json({
      schemas: [listSchema], totalResults: total.results[0].total, startIndex,
      itemsPerPage: page.results.length, Resources: page.results.map(user => resource(c, workspace, user)),
    }, 200, contentType)
  })
  app.get('/:workspace/Users/:id', async c => {
    const { workspace, id } = c.req.param()
    await scimAuthority(c, workspace)
    const user = await c.env.DB.prepare(`SELECT ${fields} ${managedUsers} AND u.id=?`).bind(workspace, id).first<ScimUser>()
    if (!user) throw missing()
    return c.json(resource(c, workspace, user), 200, contentType)
  })
  app.post('/:workspace/Users', async c => {
    const workspace = c.req.param('workspace')
    const authority = await scimAuthority(c, workspace)
    const input = userInput(await jsonBody(c))
    if (input.roles === agent && !authority.allowAgents) {
      throw new ApiError(403, 'role_denied', 'Agent provisioning requires owner approval')
    }
    const db = c.env.DB
    const userId = id()
    const admission = await platformAdmissionGuard(db, workspace, userId, input.email)
    let created: boolean
    let user: ScimUser | undefined
    try {
      const [insert, , , , saved] = await db.batch<ScimUser>([
        db.prepare(`INSERT INTO users SELECT ?,?,?,?,? WHERE ${admission.sql} AND ${authority.sql}
          ON CONFLICT(email) DO NOTHING`)
          .bind(userId, input.email, input.name, '!email-link', now(), ...admission.bindings, ...authority.bindings),
        db.prepare('INSERT INTO memberships SELECT ?,?,?,? WHERE changes()=1')
          .bind(workspace, userId, input.roles, Number(input.active)),
        db.prepare('INSERT INTO platform_scim_users SELECT ?,?,? WHERE changes()=1')
          .bind(workspace, userId, input.externalId),
        auditStatement(c, 'scim.user_provisioned', userId, { roles: JSON.parse(input.roles), active: input.active }, true),
        db.prepare(`SELECT ${fields} ${managedUsers} AND u.email=? AND ${admission.sql} AND ${authority.sql}`)
          .bind(workspace, input.email, ...admission.bindings, ...authority.bindings),
      ])
      created = !!insert.meta.changes
      user = saved.results[0]
    } catch (error) {
      if (String(error).includes('UNIQUE constraint failed: platform_scim_users.workspace_id, platform_scim_users.external_id')) {
        throw conflict()
      }
      throw error
    }
    if (!user || user.external_id !== input.externalId || user.roles_json !== input.roles) {
      await authority.check()
      await assertPlatformAdmission(db, workspace, userId, input.email)
      throw conflict()
    }
    const record = resource(c, workspace, user)
    return c.json(record, created ? 201 : 200, { ...contentType, Location: record.meta.location })
  })
  app.patch('/:workspace/Users/:id', async c => {
    const { workspace, id: userId } = c.req.param()
    const authority = await scimAuthority(c, workspace)
    const active = patchActive(await jsonBody(c))
    const db = c.env.DB
    const select = `SELECT ${fields} ${managedUsers} AND u.id=?`
    const user = await db.prepare(select).bind(workspace, userId).first<ScimUser>()
    if (!user) throw missing()
    if (active && user.roles_json === agent && !authority.allowAgents) {
      throw new ApiError(403, 'role_denied', 'Agent provisioning requires owner approval')
    }
    const admission = await platformAdmissionGuard(db, workspace, userId, user.email)
    const [, , , readback] = await db.batch<ScimUser>([
      db.prepare(`UPDATE memberships AS m SET active=? WHERE m.workspace_id=? AND m.user_id=? AND m.active<>?
        AND m.roles_json=? AND ${manageable}
        AND EXISTS(SELECT 1 FROM platform_scim_users WHERE workspace_id=m.workspace_id AND user_id=m.user_id)
        AND EXISTS(SELECT 1 FROM users WHERE id=m.user_id AND email=?)
        AND ${admission.sql} AND ${authority.sql}`)
        .bind(Number(active), workspace, userId, Number(active), user.roles_json, user.email,
          ...admission.bindings, ...authority.bindings),
      auditStatement(c, active ? 'scim.user_reactivated' : 'scim.user_deactivated', userId, {}, true),
      db.prepare('DELETE FROM sessions WHERE workspace_id=? AND user_id=? AND changes()>0 AND ?=0')
        .bind(workspace, userId, Number(active)),
      db.prepare(`${select} AND u.email=? AND m.roles_json=? AND ${admission.sql} AND ${authority.sql}`)
        .bind(workspace, userId, user.email, user.roles_json, ...admission.bindings, ...authority.bindings),
    ])
    const saved = readback.results[0]
    if (!saved || !!saved.active !== active) {
      await authority.check()
      await assertPlatformAdmission(db, workspace, userId, user.email)
      throw new ApiError(409, 'membership_changed', 'The membership changed. Read the user and retry.')
    }
    return c.json(resource(c, workspace, saved), 200, contentType)
  })
  return app
}
