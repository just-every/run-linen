import type { Context } from 'hono'
import { ApiError } from './http'
import { platformAdmissionGuard } from './privacy'
import type { AppEnv } from './types'

// Recheck the actor in the transaction that grants or changes membership.
export async function memberOwnerGuard(c: Context<AppEnv>) {
  const p = c.get('principal')
  const user = await c.env.DB.prepare('SELECT email FROM users WHERE id=?').bind(p.userId).first<{ email: string }>()
  if (!user) throw new ApiError(403, 'forbidden', 'Current workspace owner required')
  const admission = await platformAdmissionGuard(c.env.DB, p.workspaceId, p.userId, user.email)
  return {
    sql: `EXISTS(SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id,json_each(m.roles_json) r
      WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value='owner' AND u.email=?) AND ${admission.sql}`,
    bindings: [p.workspaceId, p.userId, user.email, ...admission.bindings],
  }
}
