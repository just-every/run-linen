import type { Context } from 'hono';
import { ApiError, jsonBody } from './http';
import type { AppEnv } from './types';

export type PortalLocale = 'en-US' | 'es-US';

export async function portalLocale(db: D1Database, {workspaceId, userId}: {workspaceId: string; userId: string}): Promise<PortalLocale> {
  const preference = await db.prepare('SELECT locale FROM work_portal_preferences WHERE workspace_id=? AND user_id=?')
    .bind(workspaceId, userId).first<{locale: PortalLocale}>();
  return preference?.locale ?? 'en-US';
}

export async function savePortalLocale(c: Context<AppEnv>) {
  const {locale} = await jsonBody(c);
  if (locale !== 'en-US' && locale !== 'es-US')
    throw new ApiError(422, 'portal_locale', 'Choose English (United States) or Español (Estados Unidos).');
  const {workspaceId, userId} = c.get('principal');
  const result = await c.env.DB.prepare(`INSERT INTO work_portal_preferences(workspace_id,user_id,locale)
    SELECT m.workspace_id,m.user_id,? FROM memberships m
    WHERE m.workspace_id=? AND m.user_id=? AND m.active=1
      AND NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=m.workspace_id AND e.person_id=m.user_id)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET locale=excluded.locale`)
    .bind(locale, workspaceId, userId).run();
  if (!result.meta.changes) throw new ApiError(403, 'membership_required', 'Current membership is required.');
  return c.json({locale});
}
