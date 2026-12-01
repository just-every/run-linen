import { fulfilmentRequiresManager } from './fulfilment-configuration';
import { getWork, type WorkContext, type WorkRecord } from './core';
import { fulfilmentManagerApproval } from './fulfilment-authority';
import { softwareDutyMatch } from './software-seat-waitlist';
import { now } from '../../platform/http';
export const waitingForLicense = 'Waiting for a license';

/** Read-only business gate for authorized ticket readers. */
export async function getFulfilmentReadiness(ctx: WorkContext, workId: string, catalogId: string) {
  return checkFulfilmentReadiness(ctx, await getWork(ctx,workId), catalogId);
}

/** Internal gate shared by allocation and execution. Allocation checks prerequisites before owning a seat. */
export async function checkFulfilmentReadiness(ctx: WorkContext, work: WorkRecord, catalogId: string, mode: 'allocation' | 'team-task' | 'fulfilment' = 'fulfilment') {
  const workId=work.id,db=ctx.env.DB,w=ctx.principal.workspaceId;
  const catalog=await db.prepare('SELECT * FROM work_catalog WHERE workspace_id=? AND id=?').bind(w,catalogId).first<any>();
  const f=await db.prepare('SELECT * FROM work_fulfilments WHERE workspace_id=? AND work_id=? AND catalog_id=?').bind(w,workId,catalogId).first<any>();
  const ownerId=(f?.application_json?JSON.parse(f.application_json).ownerId:null)||catalog?.owner_id||work.assignee_id||work.requester_id;
  const blocked=(reason:string,holder:string|null=ownerId)=>({ready:false,reason,ownerId:holder});
  if(!catalog)return blocked('Catalogue item is unavailable; fulfilment owner must review');
  if(['closed','cancelled'].includes(work.state))return blocked('Work is closed or cancelled');
  if(!f || f.beneficiary_id!==work.beneficiary_id)return blocked('Current exact fulfilment beneficiary required');
  if(f.expires_at && f.expires_at<=now())return blocked('Requested access expiry has passed');
  const erased=await db.prepare('SELECT 1 FROM work_erasure WHERE workspace_id=? AND person_id=?').bind(w,f.beneficiary_id).first();
  const person=await db.prepare('SELECT active,merged_into FROM work_people WHERE workspace_id=? AND member_id=?').bind(w,f.beneficiary_id).first<any>();
  const member=await db.prepare('SELECT 1 FROM memberships WHERE workspace_id=? AND user_id=? AND active=1').bind(w,f.beneficiary_id).first();
  if(erased || (person && (!person.active || person.merged_into)) || !member)
    return blocked('Current active beneficiary identity required');
  const manager=await fulfilmentManagerApproval(ctx,work,catalog,f);
  // Only a recorded manager other than the person can decide; without one, the step is recording a manager, not a fallback holder.
  if(manager.rejected)return blocked('Approval was rejected; the request needs a fresh submission');
  if(!manager.allowed && await fulfilmentRequiresManager(ctx,catalog,f) && (!manager.holderId || manager.holderId===f.beneficiary_id))
    return blocked('Missing authoritative manager; owner must resolve authority',null);
  if(!manager.allowed && manager.pendingStage)return blocked(`Approval stage "${manager.pendingStage}" is waiting for its decision`);
  if(!manager.allowed)return blocked('Current scoped manager approval is required',manager.holderId);
  const software = catalog.kind === 'software' && catalog.capacity !== null;
  if (software && work.state === 'paused') return blocked('The request is paused');
  if(catalog.capacity!==null && !software) {
    const reservation=await db.prepare(`SELECT 1 FROM work_catalog_reservations WHERE workspace_id=? AND catalog_id=?
      AND work_id=? AND beneficiary_id=? AND released_at IS NULL`).bind(w,catalogId,workId,f.beneficiary_id).first();
    const count=await db.prepare('SELECT COUNT(*) n FROM work_catalog_reservations WHERE workspace_id=? AND catalog_id=? AND released_at IS NULL')
      .bind(w,catalogId).first<{n:number}>();
    if(!reservation || catalog.capacity<=0 || (count?.n||0)>catalog.capacity)
      return blocked('Current catalogue capacity and an owned reservation are required');
  }
  const held=await db.prepare("SELECT 1 FROM work_obligations WHERE workspace_id=? AND work_id=? AND target=? AND last_error LIKE 'Restored held obligation%' LIMIT 1")
    .bind(w,workId,catalog.target).first();
  if(held)return blocked('Restored fulfilment is held for source-effect reconciliation');
  const prepared=await db.prepare("SELECT 1 FROM work_fulfilment_amendments WHERE workspace_id=? AND work_id=? AND state='prepared'").bind(w,workId).first();
  if(prepared)return blocked('Expiry correction is being reconciled; retain the existing effect');
  if (software && mode !== 'allocation') {
    const waived = await db.prepare(`SELECT 1 FROM work_obligations o
      JOIN work_fulfilments f ON f.workspace_id=o.workspace_id AND f.work_id=o.work_id
      JOIN work_catalog c ON c.workspace_id=f.workspace_id AND c.id=f.catalog_id
      WHERE f.workspace_id=? AND f.id=? AND o.state='waived' AND ${softwareDutyMatch}`)
      .bind(w,f.id).first();
    if (waived) return mode === 'team-task'
      ? {ready:true,reason:null,ownerId}
      : blocked('Software fulfilment was waived');
    const seat = await db.prepare(`SELECT 1 FROM work_catalog_reservations r
      JOIN work_catalog c ON c.workspace_id=r.workspace_id AND c.id=r.catalog_id
      WHERE r.workspace_id=? AND r.catalog_id=? AND r.work_id=? AND r.beneficiary_id=? AND r.released_at IS NULL
      AND c.capacity>0 AND (SELECT COUNT(*) FROM work_catalog_reservations held
        WHERE held.workspace_id=c.workspace_id AND held.catalog_id=c.id AND held.released_at IS NULL)<=c.capacity`)
      .bind(w,catalogId,workId,f.beneficiary_id).first();
    if (!seat) return blocked(waitingForLicense);
  }
  return {ready:true,reason:null,ownerId};
}
