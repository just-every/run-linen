import { assertDepartmentConfig } from './department-spaces';
import { normalizeAudience, validateValues, restrictedAudience } from './catalog-audience';
import { resolveApplication } from './application-catalog';
import { currentWorkPrincipal } from './identity';
import { ApiError, id, now, requiredString } from '../../platform/http';
import { permit, type WorkContext } from './core';
import { normalizeCatalogForm, validateCatalogAnswers } from './catalog-form-schema';
import { normalizeTaskPlan } from './catalog-task-plan';
import { QUOTE_VISIBILITY, quoteRequiredMessage } from './catalog-quotes';

export const catalogKinds = ['access', 'software', 'device', 'account', 'service'];
export const catalogChanged = 'This item changed while you were filling it in. Review it and submit again.';

export async function createCatalogItem(
  ctx: WorkContext,
  input: {
    name: string;
    nameEsUS?: unknown;
    kind: "access" | "software" | "device" | "account" | "service";
    target?: string;
    ownerId?: string;
    applicationId?: string;
    entitlementId?: string;
    requiresManager?: boolean;
    deskPickupSwap?: boolean;
    capacity?: number;
    form?: unknown;
    audience?: unknown;
    tasks?: unknown;
    departmentId?: unknown;
  },
) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  const application = input.applicationId && input.entitlementId ? await resolveApplication(ctx,input.applicationId,input.entitlementId) : null;
  if(Boolean(input.applicationId)!==Boolean(input.entitlementId))throw new ApiError(422,'application_link','Application and entitlement must be selected together');
  if(application) {
    if(input.kind==='device' || input.kind==='account' || input.kind==='service' || (input.target && input.target!==application.target) || (input.ownerId && input.ownerId!==application.ownerId))
      throw new ApiError(422,'application_link','Linked catalog target and owner come from the application');
    input={...input,target:application.target,ownerId:application.ownerId};
  }
  if (
    !input.name ||
    !input.target ||
    !input.ownerId ||
    !catalogKinds.includes(input.kind) ||
    (input.capacity !== undefined &&
      (!Number.isInteger(input.capacity) || input.capacity < 0))
  )
    throw new ApiError(
      422,
      "catalog_invalid",
      "Name, target, owner, kind and nonnegative capacity required",
    );
  if (input.deskPickupSwap !== undefined && (typeof input.deskPickupSwap !== 'boolean' || (input.deskPickupSwap && input.kind !== 'device')))
    throw new ApiError(422, 'desk_pickup_swap', 'Desk-pickup swaps require a hardware catalog item');
  const departmentId = await assertDepartmentConfig(ctx,input.departmentId);
  const nameEsUS = input.nameEsUS == null ? null : requiredString(input.nameEsUS,'Spanish catalog name',200);
  const itemId = id(), form = normalizeCatalogForm(input.form), audience=normalizeAudience(input.audience), values=await validateValues(ctx,audience), guard=id(),
    tasks=await normalizeTaskPlan(ctx,input.tasks??[]);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(`INSERT INTO work_fulfilment_link_guards VALUES(?,CASE WHEN ${values.sql}
      AND (? IS NULL OR EXISTS(SELECT 1 FROM work_departments WHERE workspace_id=? AND id=? AND active=1))
      AND EXISTS(SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value='owner') THEN 1 ELSE 0 END)`)
      .bind(guard,...values.bindings,departmentId,ctx.principal.workspaceId,departmentId,ctx.principal.workspaceId,ctx.principal.userId),
    ctx.env.DB.prepare("INSERT INTO work_catalog(id,workspace_id,name,kind,target,owner_id,requires_manager,capacity,revision,application_id,entitlement_id,form_json,audience_json,tasks_json,department_id,desk_pickup_swap,name_es_us) VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?)")
    .bind(
      itemId,
      ctx.principal.workspaceId,
      input.name,
      input.kind,
      input.target,
      input.ownerId,
      Number(Boolean(input.deskPickupSwap || input.requiresManager)),
      input.capacity ?? null,
      input.applicationId || null,
      input.entitlementId || null,
      JSON.stringify(form),
      JSON.stringify(audience),
      JSON.stringify(tasks),
      departmentId,
      Number(input.deskPickupSwap ?? false),
      nameEsUS,
    ),
    ctx.env.DB.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)")
      .bind(id(),ctx.principal.workspaceId,ctx.principal.userId,'catalog.created',itemId,JSON.stringify({revision:1}),now()),
    ctx.env.DB.prepare('DELETE FROM work_fulfilment_link_guards WHERE id=?').bind(guard),
  ]);
  return { id: itemId };
}

/** Item bindings keep their existing action semantics; editing versioned form metadata grants no authority. */
export async function editCatalogForm(ctx: WorkContext, catalogId: string, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx); permit(ctx, ['owner']);
  if (!Number.isInteger(input.revision)) throw new ApiError(422,'catalog_revision','Current item revision required');
  const saved=await ctx.env.DB.prepare('SELECT department_id,name_es_us FROM work_catalog WHERE workspace_id=? AND id=?').bind(ctx.principal.workspaceId,catalogId).first<{department_id:string|null;name_es_us:string|null}>();
  if(!saved)throw new ApiError(404,'not_found','Catalog item unavailable');
  const departmentId=await assertDepartmentConfig(ctx,Object.hasOwn(input,'departmentId')?input.departmentId:saved.department_id);
  const form = normalizeCatalogForm(input.form), name = requiredString(input.name,'name',200);
  const nameEsUS = Object.hasOwn(input,'nameEsUS')
    ? input.nameEsUS === null ? null : requiredString(input.nameEsUS,'Spanish catalog name',200)
    : saved.name_es_us;
  const results = await ctx.env.DB.batch([ctx.env.DB.prepare(`UPDATE work_catalog SET name=?,name_es_us=?,form_json=?,department_id=?,revision=revision+1
    WHERE workspace_id=? AND id=? AND revision=? AND (? IS NULL OR EXISTS(SELECT 1 FROM work_departments WHERE workspace_id=? AND id=? AND active=1)) AND EXISTS(SELECT 1 FROM memberships m,json_each(m.roles_json) r WHERE m.workspace_id=work_catalog.workspace_id AND m.user_id=? AND m.active=1 AND r.value='owner')`).bind(name,nameEsUS,JSON.stringify(form),departmentId,ctx.principal.workspaceId,catalogId,input.revision,departmentId,ctx.principal.workspaceId,departmentId,ctx.principal.userId),
    ctx.env.DB.prepare("INSERT INTO audit_events SELECT ?,?,?,'catalog.form_edited',?,?,? WHERE changes()=1")
      .bind(id(),ctx.principal.workspaceId,ctx.principal.userId,catalogId,JSON.stringify({fromRevision:input.revision,toRevision:Number(input.revision)+1,fromDepartmentId:saved.department_id,toDepartmentId:departmentId}),now()),
  ]);
  if (!results[0].meta.changes) throw new ApiError(409,'catalog_changed','Catalog item changed; refresh before editing');
  return {id:catalogId,revision:Number(input.revision)+1};
}
export async function catalogRequestSnapshot(ctx: WorkContext, workId: string, catalog: any,
  input: {catalogRevision?: number; answers?: unknown}, fresh=false) {
  const prior = fresh ? null : await ctx.env.DB.prepare('SELECT catalog_snapshot_json FROM work_fulfilments WHERE workspace_id=? AND work_id=? AND catalog_id=?')
    .bind(ctx.principal.workspaceId,workId,catalog.id).first<{catalog_snapshot_json:string|null}>();
  if (prior?.catalog_snapshot_json) {
    const saved=JSON.parse(prior.catalog_snapshot_json);
    if(input.answers!==undefined && JSON.stringify(validateCatalogAnswers(saved.form,input.answers))!==JSON.stringify(saved.answers))
      throw new ApiError(409,'catalog_answers_changed','Existing request keeps its submitted answers; start a separate request for a different form');
    return saved;
  }
  const form=normalizeCatalogForm(JSON.parse(catalog.form_json));
  if ((restrictedAudience(catalog) || form.fields.length || form.costCents!==null || form.deliveryHours!==null || form.quoteRequired || input.catalogRevision!==undefined) && input.catalogRevision!==catalog.revision)
    throw new ApiError(409,'catalog_changed',catalogChanged);
  const answers=validateCatalogAnswers(form,input.answers??{});
  // The quote the requester attached for this item is frozen by id and hash; Linen never reads its amount.
  const quote=form.quoteRequired ? await ctx.env.DB.prepare(`SELECT id,sha256,size FROM work_attachments WHERE workspace_id=? AND work_id=? AND catalog_id=?
    AND visibility=? AND fulfilment_id IS NULL ORDER BY created_at DESC,id LIMIT 1`).bind(ctx.principal.workspaceId,workId,catalog.id,QUOTE_VISIBILITY).first<{id:string;sha256:string;size:number}>() : null;
  if(form.quoteRequired && !quote)throw new ApiError(422,'catalog_quote_required',quoteRequiredMessage);
  return {catalogId:catalog.id,requiresManager:Boolean(catalog.desk_pickup_swap || catalog.requires_manager),departmentId:catalog.department_id??null,revision:catalog.revision,name:catalog.name,...(catalog.name_es_us?{nameEsUS:catalog.name_es_us}:{}),submittedBy:ctx.principal.userId,form,answers,...(quote?{quote}:{})};
}
