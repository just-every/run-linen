import { readHistoryEvent } from '../history/event';
import { ApiError, id, now, requiredString } from '../../platform/http';
import { approvalGuard } from './approval-guard';
import { custodyChangeStatements, openSwapReturn, type CustodyAsset } from './assets';
import { getWork, permit, type WorkContext } from './core';
import { departmentWorkBatch, workDepartmentStaffSql, workReadSql } from './department-spaces';
import { getFulfilmentReadiness } from './fulfilment-readiness';
import { currentWorkPrincipal } from './identity';
import { bindingErasureGuard, personForMember } from './person-binding';
import { obligationHistory } from './work-history';

const heldStates = ['assigned', 'received', 'repair', 'missing'];
const stockStates = ['stock', 'returned'];
type Pickup = {
  id:string; work_id:string; catalog_id:string; beneficiary_id:string; owner_id:string;
  state:string; revision:number; last_error:string|null; custody_event_id:string|null;
};

async function pickupDuty(ctx: WorkContext, pickupId: string) {
  const row = await ctx.env.DB.prepare("SELECT * FROM work_obligations WHERE workspace_id=? AND id=? AND kind='device.pickup'")
    .bind(ctx.principal.workspaceId,pickupId).first<Pickup>();
  if (!row) throw new ApiError(404,'not_found','Laptop swap not found');
  return row;
}

async function returnDuty(ctx: WorkContext, pickup: Pickup) {
  return ctx.env.DB.prepare(`SELECT o.id,o.target,o.state,o.revision,a.serial,a.person_id,a.state asset_state,
    replacement.serial replacement_serial,c.person_id pickup_person,receipt.id receipt_id,
    history.actor_id receipt_actor,history.detail_json receipt_history
    FROM work_obligations o
    LEFT JOIN work_assets a ON a.workspace_id=o.workspace_id AND a.id=o.target
    JOIN work_custody c ON c.workspace_id=o.workspace_id AND c.id=? AND c.kind='desk_pickup'
    LEFT JOIN work_assets replacement ON replacement.workspace_id=c.workspace_id AND replacement.id=c.asset_id
    LEFT JOIN work_custody receipt ON receipt.workspace_id=o.workspace_id AND receipt.id=o.custody_event_id
      AND receipt.asset_id=o.target AND receipt.kind='write_off'
    LEFT JOIN audit_events history ON history.workspace_id=receipt.workspace_id AND history.target=receipt.asset_id
      AND history.id=receipt.id AND history.action='work.asset_custody_changed'
    WHERE o.workspace_id=? AND o.work_id=? AND o.depends_on=? AND o.kind='device.swap_return'`)
    .bind(pickup.custody_event_id,ctx.principal.workspaceId,pickup.work_id,pickup.id)
    .first<{id:string;target:string;state:string;revision:number;serial:string|null;person_id:string|null;
      asset_state:string|null;replacement_serial:string|null;pickup_person:string|null;receipt_id:string|null;receipt_actor:string|null;receipt_history:string|null}>();
}

export async function listAssetSwaps(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner','operator']);
  const w=ctx.principal.workspaceId;
  const rows=(await ctx.env.DB.prepare(`SELECT o.*,w.title,w.state work_state FROM work_obligations o
    JOIN work_records w ON w.workspace_id=o.workspace_id AND w.id=o.work_id
    JOIN memberships m ON m.workspace_id=w.workspace_id AND m.user_id=? AND m.active=1
    WHERE o.workspace_id=? AND o.kind='device.pickup' AND (w.state<>'cancelled' OR o.state='verified')
      AND ${workReadSql('w','m',false)} AND ${workDepartmentStaffSql('w','m')}
    ORDER BY o.due_at DESC,o.id`)
    .bind(ctx.principal.userId,w).all<Pickup & {title:string;work_state:string}>()).results;
  return {items:await Promise.all(rows.map(async pickup => {
    const returned = await returnDuty(ctx,pickup);
    if (returned) {
      const receipt = returned.receipt_history && returned.receipt_actor && returned.receipt_id
        ? await readHistoryEvent(ctx,'work.asset_custody_changed',returned.receipt_history,returned.receipt_actor,returned.receipt_id) : null;
      return {id:pickup.id,workId:pickup.work_id,title:pickup.title,revision:pickup.revision,
        returnDuty:{assetId:returned.target,serial:returned.serial,replacementSerial:returned.replacement_serial,revision:returned.revision,
          state:returned.state,assetState:returned.asset_state,reason:receipt?.changes.find(c=>c.field==='evidence')?.after,
          canWriteOff:ctx.principal.roles.includes('owner') && returnCanBeWrittenOff(returned)}};
    }
    if (pickup.state==='verified') return {id:pickup.id,workId:pickup.work_id,title:pickup.title,
      revision:pickup.revision,reason:'Pickup is recorded. The return record is unavailable.'};
    const problem = await pickupProblem(ctx,pickup,pickup.work_state);
    const person = !problem ? await personForMember(ctx,pickup.beneficiary_id) : null;
    return {id:pickup.id,workId:pickup.work_id,title:pickup.title,revision:pickup.revision,personId:person?.id,
      reason:problem ?? (person ? null : 'Review the employee’s directory binding before recording pickup.')};
  }))};
}

async function pickupProblem(ctx: WorkContext, pickup: Pickup, workState: string) {
  if (workState!=='open') return 'The request must be open before recording pickup.';
  if (!['pending','blocked'].includes(pickup.state)) return 'This pickup is already recorded or unavailable.';
  const gate = await getFulfilmentReadiness(ctx,pickup.work_id,pickup.catalog_id);
  return gate.ready ? null : gate.reason;
}

export async function recordSwapPickup(ctx: WorkContext, pickupId: string, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner','operator']);
  const pickup=await pickupDuty(ctx,pickupId), work=await getWork(ctx,pickup.work_id);
  const approval = await approvalGuard(ctx,work.id,pickup.catalog_id,true);
  const problem = await pickupProblem(ctx,pickup,work.state);
  if (problem) throw new ApiError(409,'pickup_not_ready',problem);
  if (input.revision!==pickup.revision) throw new ApiError(409,'revision_conflict','Pickup changed; reload before recording it');
  const oldId=requiredString(input.oldAssetId,'oldAssetId',100), replacementId=requiredString(input.replacementAssetId,'replacementAssetId',100);
  const evidence=requiredString(input.evidence,'Pickup receipt evidence',1000);
  const person=await personForMember(ctx,pickup.beneficiary_id);
  if (!person) throw new ApiError(409,'pickup_person_unbound','Review the employee’s directory binding before recording pickup');
  const admission=await bindingErasureGuard(ctx,person,pickup.beneficiary_id,person.manager_id);
  const db=ctx.env.DB,w=ctx.principal.workspaceId;
  const assets=(await db.prepare('SELECT id,state,person_id,location,revision FROM work_assets WHERE workspace_id=? AND id IN (?,?)')
    .bind(w,oldId,replacementId).all<CustodyAsset>()).results;
  const old=assets.find(a=>a.id===oldId), replacement=assets.find(a=>a.id===replacementId);
  if (!old || old.person_id!==person.id || !heldStates.includes(old.state))
    throw new ApiError(422,'swap_old_laptop','Choose the old laptop currently in this employee’s custody');
  if (!replacement || replacement.id===old.id || replacement.person_id || !stockStates.includes(replacement.state))
    throw new ApiError(422,'swap_replacement_stock','Choose a distinct, unassigned replacement from stock');
  const at=now(), eventId=id(), returnId=id(), guard=id();
  const returned={...pickup,id:returnId};
  await departmentWorkBatch(ctx,work,[approval.start,
    db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN
      EXISTS(SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value IN ('owner','operator'))
      AND EXISTS(SELECT 1 FROM work_obligations WHERE workspace_id=? AND id=? AND revision=? AND state IN ('pending','blocked'))
      AND EXISTS(SELECT 1 FROM work_fulfilments WHERE workspace_id=? AND work_id=? AND catalog_id=?
        AND (expires_at IS NULL OR expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      AND EXISTS(SELECT 1 FROM work_assets WHERE workspace_id=? AND id=? AND revision=? AND person_id=?)
      AND EXISTS(SELECT 1 FROM work_assets WHERE workspace_id=? AND id=? AND revision=? AND person_id IS NULL)
      AND NOT ${openSwapReturn('?','?')} AND NOT ${openSwapReturn('?','?')}
      AND EXISTS(SELECT 1 FROM work_people WHERE workspace_id=? AND id=? AND revision=? AND member_id=? AND binding_id=? AND active=1 AND merged_into IS NULL)
      AND ${admission.sql} THEN 1 ELSE 0 END)`)
      .bind(guard,w,ctx.principal.userId,w,pickup.id,pickup.revision,w,work.id,pickup.catalog_id,w,old.id,old.revision,person.id,
        w,replacement.id,replacement.revision,w,old.id,w,replacement.id,w,person.id,person.revision,pickup.beneficiary_id,person.binding_id,...admission.bindings),
    ...custodyChangeStatements(ctx,replacement,{command:'desk_pickup',state:'received',person:person.id,evidence,at,eventId}),
    db.prepare(`UPDATE work_obligations SET state='verified',revision=revision+1,last_error=NULL,
      custody_event_id=?,completed_by=?,completed_at=? WHERE workspace_id=? AND id=?`)
      .bind(eventId,ctx.principal.userId,at,w,pickup.id),
    obligationHistory(ctx,pickup,'work.obligation_changed',{state:pickup.state},{state:'verified',revision:pickup.revision+1},at),
    db.prepare(`INSERT INTO work_obligations(id,workspace_id,work_id,kind,target,beneficiary_id,due_at,state,owner_id,title,catalog_id,depends_on)
      VALUES(?,?,?,'device.swap_return',?,?,?,'pending',?,'Return old laptop',?,?)`)
      .bind(returnId,w,work.id,old.id,pickup.beneficiary_id,at,pickup.owner_id,pickup.catalog_id,pickup.id),
    obligationHistory(ctx,returned,'work.task_created',null,{state:'pending',kind:'device.swap_return',title:'Return old laptop',owner:pickup.owner_id,dueAt:at},at),
    db.prepare('UPDATE work_records SET updated_at=? WHERE workspace_id=? AND id=?').bind(at,w,work.id),
    db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard),approval.end,
  ],'staff');
  return {id:pickup.id,state:'open',custodyEventId:eventId,returnId};
}

function returnCanBeWrittenOff(row: NonNullable<Awaited<ReturnType<typeof returnDuty>>>) {
  return ['pending','blocked'].includes(row.state) && Boolean(row.person_id) && row.person_id===row.pickup_person
    && heldStates.includes(row.asset_state ?? '');
}

export async function writeOffSwapLaptop(ctx: WorkContext, pickupId: string, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx,['owner']);
  const pickup=await pickupDuty(ctx,pickupId), work=await getWork(ctx,pickup.work_id);
  const returned=await returnDuty(ctx,pickup);
  if (!returned || !returnCanBeWrittenOff(returned))
    throw new ApiError(409,'write_off_unavailable','The old laptop must still be in the recorded employee’s custody to write it off');
  if (input.revision!==returned.revision) throw new ApiError(409,'revision_conflict','Return duty changed; reload before recording write-off');
  const reason=requiredString(input.reason,'Write-off reason',500);
  const db=ctx.env.DB,w=ctx.principal.workspaceId,at=now(),eventId=id(),guard=id();
  const old=await db.prepare('SELECT id,state,person_id,location,revision FROM work_assets WHERE workspace_id=? AND id=?')
    .bind(w,returned.target).first<CustodyAsset>();
  if (!old || old.person_id!==returned.pickup_person || !heldStates.includes(old.state))
    throw new ApiError(409,'write_off_unavailable','The old laptop’s custody changed; reload before recording write-off');
  await departmentWorkBatch(ctx,work,[
    db.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN
      EXISTS(SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value='owner')
      AND EXISTS(SELECT 1 FROM work_obligations WHERE workspace_id=? AND id=? AND revision=? AND state IN ('pending','blocked'))
      AND EXISTS(SELECT 1 FROM work_assets WHERE workspace_id=? AND id=? AND revision=? AND person_id=?)
      THEN 1 ELSE 0 END)`)
      .bind(guard,w,ctx.principal.userId,w,returned.id,returned.revision,w,old.id,old.revision,old.person_id),
    ...custodyChangeStatements(ctx,old,{command:'write_off',state:'written_off',person:null,evidence:reason,at,eventId,keepOpenSwap:true}),
    db.prepare(`UPDATE work_obligations SET state='done',revision=revision+1,last_error=NULL,
      custody_event_id=?,completed_by=?,completed_at=? WHERE workspace_id=? AND id=?`)
      .bind(eventId,ctx.principal.userId,at,w,returned.id),
    obligationHistory(ctx,{...pickup,id:returned.id},'work.task_completed',{state:returned.state},
      {state:'done',completedBy:ctx.principal.userId,completedAt:at,revision:returned.revision+1},at),
    db.prepare('UPDATE work_records SET updated_at=? WHERE workspace_id=? AND id=?').bind(at,w,work.id),
    db.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard),
  ],'staff');
  return {id:pickup.id,state:'closed',custodyEventId:eventId};
}
