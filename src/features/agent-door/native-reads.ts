import type { Env, Role } from '../../platform/types';
import type { Principal } from '../../modules/agent-door/index.ts';
import { ToolRefusal } from '../../modules/agent-door/index.ts';
import { nativeStore } from '../../platform/base-auth/store';
import { getWork, listWork, type WorkContext, type WorkRecord } from '../work/core';
import { projectTicket, projectHistory } from '../mcp/projection';
import { installationOwner } from './people';

export async function personContext(env: Env, ctx: Pick<Principal, 'person'>): Promise<WorkContext> {
  // Business admits sponsors in the installation owner's workspace. A user's
  // other active memberships must not select the workspace for ticket reads.
  const owner = await installationOwner(env);
  const p = owner && await nativeStore(env).byId(ctx.person.id, owner.workspaceId);
  if (!p || p.status !== 'active' || p.email.toLowerCase() !== ctx.person.email.toLowerCase()) throw new ToolRefusal('not_found');
  const membership = await env.DB.prepare('SELECT roles_json FROM memberships WHERE workspace_id=? AND user_id=? AND active=1')
    .bind(p.workspaceId,p.id).first<{roles_json:string}>();
  if (!membership) throw new ToolRefusal('not_found');
  return { env, principal: { userId:p.id, workspaceId:p.workspaceId, roles:JSON.parse(membership.roles_json) as Role[] } };
}
export function normal(row: WorkRecord) {
  return row.sensitivity === 'normal' && row.department_kind !== 'hr' && JSON.parse(row.protected_departments_json ?? '[]').length === 0;
}
export async function personTicket(native: WorkContext, id: string) {
  const row = await getWork(native,id);
  if (!normal(row)) throw new ToolRefusal('not_found');
  return row;
}
async function recheckPersonTicket(native: WorkContext, row: WorkRecord) {
  const current = await personTicket(native, row.id);
  if (current.revision !== row.revision) throw new ToolRefusal('not_found');
}
/** Same native person/department check as the screen, followed by the MCP privacy projection. */
export async function personRead(native: WorkContext, verb: 'work.list'|'work.get'|'work.history'|'work.search', args: Record<string, any>) {
  const { env } = native;
  const reader = {workspace_id:native.principal.workspaceId,principal_id:native.principal.userId};
  if (verb === 'work.get' || verb === 'work.history') {
    const row = await personTicket(native,args.workId);
    const result = verb === 'work.get' ? await projectTicket(env,reader,row) : await projectHistory(env,reader,row);
    await recheckPersonTicket(native,row);
    return result;
  }
  const candidates = await listWork(native,{restricted:false,...(args.groupId?{groupId:args.groupId}:{})});
  const items = [];
  for (const row of candidates as WorkRecord[]) {
    if (!normal(row)) continue;
    const projected = await projectTicket(env,reader,row);
    const history = verb==='work.search' ? await projectHistory(env,reader,row) : undefined;
    if (verb==='work.search' && !JSON.stringify({...projected,history}).normalize('NFKC').toLowerCase().includes(args.query.normalize('NFKC').toLowerCase())) continue;
    await recheckPersonTicket(native,row);
    items.push(projected);
  }
  const offset=args.offset??0,limit=args.limit??50;
  return {items:items.slice(offset,offset+limit),total:items.length,nextOffset:offset+limit<items.length?offset+limit:null};
}
