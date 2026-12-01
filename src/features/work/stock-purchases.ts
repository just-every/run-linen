import { ApiError, id, now, requiredString } from "../../platform/http";
import { currentWorkPrincipal } from "./identity";
import type { WorkContext } from "./core";
import { evidenceText, readStockLine, stockKeeper } from "./stock";
import { assertAdoptionEffectAllowed } from "../adoption/authority";
import { purseConnection, purseDraftBody, purseDraftSender } from "./stock-purse";

interface Purchase {
  id: string;
  line_id: string;
  quantity: number;
  unit_cents: number;
  estimate_cents: number;
  buyer: string;
  state: string;
  raised_at: string;
  item: string;
  location: string;
  purse_generation: string | null;
  purse_body: string | null;
  purse_reference: string | null;
}

// Keep the claim longer than the connector's 20-second HTTP deadline. A crash
// leaves a bounded claim, after which a retry uses the original provider key.
const purseDispatchWindowMs = 30_000;

async function loadPurchase(ctx: WorkContext, purchaseId: string) {
  await currentWorkPrincipal(ctx);
  stockKeeper(ctx);
  const purchase = await ctx.env.DB.prepare(`SELECT p.*,l.item,l.location FROM work_stock_purchases p
    JOIN work_stock_lines l ON l.workspace_id=p.workspace_id AND l.id=p.line_id WHERE p.workspace_id=? AND p.id=?`)
    .bind(ctx.principal.workspaceId, purchaseId).first<Purchase>();
  if (!purchase) throw new ApiError(404, "not_found", "Purchase request not found");
  return purchase;
}

export async function sendStockPurchase(ctx: WorkContext, purchaseId: string, automatic = false) {
  const purchase = await loadPurchase(ctx, purchaseId);
  if (purchase.purse_reference) return purchase.line_id;
  if (purchase.buyer !== "Purse" || purchase.state !== "raised")
    throw new ApiError(409, "purchase_state", "Only a raised Purse request can be sent");
  if (ctx.env.RER_DEMO === "1") {
    if (automatic) return purchase.line_id;
    throw new ApiError(409, "purse_demo", "Purse delivery is disabled in the demo");
  }
  const connection = await purseConnection(ctx);
  if (!connection) {
    if (automatic) return purchase.line_id;
    throw new ApiError(409, "purse_setup", "An owner must connect Purse first");
  }
  if (purchase.purse_generation && purchase.purse_generation !== connection.generation)
    throw new ApiError(409, "purse_connection_changed", "The Purse connection changed. Check the previous connection for the draft.");
  const send = await purseDraftSender(ctx.env, connection);
  const body = purchase.purse_body ?? purseDraftBody(connection, purchase);
  const db = ctx.env.DB, w = ctx.principal.workspaceId, me = ctx.principal.userId;
  await currentWorkPrincipal(ctx);
  stockKeeper(ctx);
  await assertAdoptionEffectAllowed(ctx, { resource: "stock_purchase", action: "send_purse_draft" });
  // The provider deduplicates exact bytes within one integration. Pin both before sending,
  // including when Linen stops after the write or loses Purse's response.
  const startedAt = now();
  const dispatchUntil = new Date(Date.parse(startedAt) + purseDispatchWindowMs).toISOString();
  const auditDetail = { buyer: "Purse", currency: "USD", estimateCents: purchase.estimate_cents, recipientCount: 1 };
  const [intent] = await db.batch<{ purse_attempts: number }>([
    db.prepare(`UPDATE work_stock_purchases SET purse_generation=?,purse_body=?,purse_attempts=purse_attempts+1,purse_rejected=0,purse_dispatch_until=?
    WHERE workspace_id=? AND id=? AND buyer='Purse' AND state='raised' AND purse_reference IS NULL
    AND (purse_dispatch_until IS NULL OR purse_dispatch_until<=?)
    AND (purse_generation IS NULL OR (purse_generation=? AND purse_body=?))
    AND EXISTS(SELECT 1 FROM work_stock_purse_connection WHERE workspace_id=? AND generation=?)
    AND EXISTS(SELECT 1 FROM memberships m,json_each(m.roles_json) r
      WHERE m.workspace_id=? AND m.user_id=? AND m.active=1 AND r.value IN ('owner','operator'))
    AND NOT EXISTS(SELECT 1 FROM workspace_settings WHERE workspace_id=? AND json_extract(settings_json,'$.executionHeld')=1)
    AND NOT EXISTS(SELECT 1 FROM adoption_holds WHERE workspace_id=? AND state='held')
    AND NOT EXISTS(SELECT 1 FROM adoption_ownership WHERE workspace_id=? AND resource='stock_purchase' AND action='send_purse_draft'
      AND (executor<>'linen' OR state<>'active' OR source_id IS NOT NULL))
    RETURNING purse_attempts`)
      .bind(connection.generation, body, dispatchUntil, w, purchase.id, startedAt, connection.generation, body,
        w, connection.generation, w, me, w, w, w),
    db.prepare("INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()>0")
      .bind(id(), w, me, "work.stock_purchase_purse_attempt", purchase.id, JSON.stringify(auditDetail), startedAt),
  ]);
  const attempt = intent.results[0];
  if (!attempt) {
    const current = await loadPurchase(ctx, purchaseId);
    if (current.purse_reference) return current.line_id;
    throw new ApiError(409, "purse_delivery_changed", "Purse delivery is in progress or the request changed. Reload stock.");
  }
  const reference = await send(purchase.id, body, purchase.estimate_cents);
  // A refusal can clear the pin only if no earlier attempt could have made a draft.
  const rejected = reference === null && attempt.purse_attempts === 1;
  const action = reference ? "work.stock_purchase_purse_draft"
    : rejected ? "work.stock_purchase_purse_rejected" : "work.stock_purchase_purse_unconfirmed";
  await db.batch([
    db.prepare(`UPDATE work_stock_purchases SET purse_dispatch_until=NULL,purse_reference=?,purse_generation=?,purse_body=?,purse_attempts=?,purse_rejected=?
      WHERE workspace_id=? AND id=? AND purse_generation=? AND purse_dispatch_until=? AND purse_reference IS NULL`)
      .bind(reference ?? null, rejected ? null : connection.generation, rejected ? null : body,
        rejected ? 0 : attempt.purse_attempts, rejected ? 1 : 0, w, purchase.id, connection.generation, dispatchUntil),
    db.prepare("INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()>0")
      .bind(id(), w, me, action, purchase.id, JSON.stringify({ ...auditDetail, reference: reference ?? null }), now()),
  ]);
  return purchase.line_id;
}

async function decide(ctx: WorkContext, purchase: Purchase, from: string[], to: string, set: string, values: unknown[], action: string, detail: unknown) {
  if (!from.includes(purchase.state)) throw new ApiError(409, "purchase_state", `This purchase request is ${purchase.state}`);
  const w = ctx.principal.workspaceId, at = now(), db = ctx.env.DB;
  const result = await db.batch([
    db.prepare(`UPDATE work_stock_purchases SET state=?,decided_by=?,decided_at=?,${set} WHERE workspace_id=? AND id=? AND state=?
      AND (purse_dispatch_until IS NULL OR purse_dispatch_until<=?)`)
      .bind(to, ctx.principal.userId, at, ...values, w, purchase.id, purchase.state, at),
    db.prepare("INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()>0").bind(id(), w, ctx.principal.userId, action, purchase.id, JSON.stringify(detail), at),
  ]);
  if (!result[0].meta.changes) throw new ApiError(409, "purchase_state", "This purchase request changed or Purse delivery is in progress. Reload stock.");
  return readStockLine(ctx, purchase.line_id);
}

export async function orderStockPurchase(ctx: WorkContext, purchaseId: string, input: Record<string, unknown>) {
  const purchase = await loadPurchase(ctx, purchaseId), reference = requiredString(input.orderReference, "orderReference", 200);
  return decide(ctx, purchase, ["raised"], "ordered", "order_reference=?", [reference], "work.stock_purchase_ordered", { orderReference: reference, sentByLinen: false });
}

export async function cancelStockPurchase(ctx: WorkContext, purchaseId: string, input: Record<string, unknown>) {
  const purchase = await loadPurchase(ctx, purchaseId), reason = requiredString(input.reason, "reason", 2000);
  return decide(ctx, purchase, ["raised", "ordered"], "cancelled", "reason=?", [reason], "work.stock_purchase_cancelled", { reason });
}

export async function receiveStockPurchase(ctx: WorkContext, purchaseId: string, input: Record<string, unknown>) {
  const purchase = await loadPurchase(ctx, purchaseId), evidence = evidenceText(input.evidence), w = ctx.principal.workspaceId, db = ctx.env.DB;
  if (purchase.state !== "ordered") throw new ApiError(409, "purchase_state", purchase.state === "raised" ? "Record the order with the buyer before receiving it" : `This purchase request is ${purchase.state}`);
  const movementId = id(), at = now(), me = ctx.principal.userId;
  const received = "EXISTS(SELECT 1 FROM work_stock_purchases WHERE workspace_id=? AND id=? AND state='received' AND received_at=? AND decided_by=?)";
  const result = await db.batch([
    db.prepare("UPDATE work_stock_purchases SET state='received',received_at=?,decided_by=?,decided_at=? WHERE workspace_id=? AND id=? AND state='ordered'")
      .bind(at, me, at, w, purchase.id),
    db.prepare(`UPDATE work_stock_lines SET on_hand=on_hand+?,revision=revision+1,latest_movement_id=? WHERE workspace_id=? AND id=? AND ${received}`)
      .bind(purchase.quantity, movementId, w, purchase.line_id, w, purchase.id, at, me),
    db.prepare(`INSERT INTO work_stock_movements(id,workspace_id,line_id,kind,quantity,purchase_id,evidence,actor_id,created_at) SELECT ?,?,?,'receive',?,?,?,?,? WHERE ${received}`)
      .bind(movementId, w, purchase.line_id, purchase.quantity, purchase.id, evidence, me, at, w, purchase.id, at, me),
    db.prepare(`INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE ${received}`)
      .bind(id(), w, me, "work.stock_purchase_received", purchase.id, JSON.stringify({ quantity: purchase.quantity, movementId }), at, w, purchase.id, at, me),
  ]);
  if (!result[0].meta.changes) throw new ApiError(409, "purchase_state", "This purchase request changed; reload");
  return readStockLine(ctx, purchase.line_id);
}
