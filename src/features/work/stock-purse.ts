import { isLoopbackHost } from "../../modules/operator-auth/index.mjs";
import { localEnabled } from "../../platform/base-auth/service";
import { decryptSecret, encryptSecret } from "../../platform/crypto";
import { ApiError, id, now, requiredString } from "../../platform/http";
import type { Env } from "../../platform/types";
import { request, safeJson } from "../connections/core";
import { permit, type WorkContext } from "./core";
import { currentWorkPrincipal } from "./identity";

interface PurseDefaults {
  supplier: string;
  costCentre: string;
  category: string;
  project: string;
  terms: string;
}

interface PurseConnection {
  generation: string;
  origin: string;
  config_json: string;
  secret_ciphertext: string;
}

export function purseConnection(ctx: WorkContext) {
  return ctx.env.DB.prepare("SELECT generation,origin,config_json,secret_ciphertext FROM work_stock_purse_connection WHERE workspace_id=?")
    .bind(ctx.principal.workspaceId).first<PurseConnection>();
}

function purseOrigin(env: Env, value: string) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url && (value === url.origin || value === url.origin + "/")) {
    const local = localEnabled(env) && isLoopbackHost(url.hostname);
    const publicHost = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname)
      && !/\.(?:localhost|local|internal|test|invalid|example)$/.test(url.hostname);
    if ((url.protocol === "https:" && (publicHost || local)) || (url.protocol === "http:" && local)) return url.origin;
  }
  throw new ApiError(422, "purse_origin", "Enter a Purse HTTPS origin, or a loopback origin in local mode");
}

export async function readPurseConnection(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "operator"]);
  const row = await purseConnection(ctx);
  return { configured: row !== null, canConfigure: ctx.principal.roles.includes("owner"), origin: row?.origin ?? null, revision: row?.generation ?? null };
}

export async function savePurseConnection(ctx: WorkContext, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  const origin = purseOrigin(ctx.env, requiredString(input.origin, "Purse origin", 2048));
  const token = requiredString(input.token, "Purse integration token", 4096);
  if (!/^[\x21-\x7e]+$/.test(token)) throw new ApiError(422, "purse_token", "Enter a Purse integration token");
  const config: PurseDefaults = {
    supplier: requiredString(input.supplier, "Purse supplier ID", 200),
    costCentre: requiredString(input.costCentre, "Purse cost centre", 200),
    category: requiredString(input.category, "Purse category", 200),
    project: requiredString(input.project, "Purse project", 200),
    terms: requiredString(input.terms, "Supplier terms", 1000),
  };
  const encrypted = await encryptSecret(ctx.env.ENCRYPTION_KEY, token);
  const { workspaceId, userId } = ctx.principal;
  const db = ctx.env.DB;
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  await db.batch([
    db.prepare(`INSERT INTO work_stock_purse_connection(workspace_id,generation,origin,config_json,secret_ciphertext) VALUES(?,?,?,?,?)
      ON CONFLICT(workspace_id) DO UPDATE SET generation=excluded.generation,origin=excluded.origin,config_json=excluded.config_json,secret_ciphertext=excluded.secret_ciphertext`)
      .bind(workspaceId, id(), origin, JSON.stringify(config), encrypted),
    db.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)")
      .bind(id(), workspaceId, userId, "work.stock_purse_configured", workspaceId, JSON.stringify({ origin }), now()),
  ]);
  return readPurseConnection(ctx);
}

export async function disconnectPurse(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner"]);
  const { workspaceId, userId } = ctx.principal;
  const db = ctx.env.DB;
  await db.batch([
    db.prepare("DELETE FROM work_stock_purse_connection WHERE workspace_id=?").bind(workspaceId),
    db.prepare("INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()>0")
      .bind(id(), workspaceId, userId, "work.stock_purse_disconnected", workspaceId, "{}", now()),
  ]);
  return readPurseConnection(ctx);
}

export function purseDraftBody(connection: PurseConnection, purchase: {
  item: string; location: string; raised_at: string; quantity: number; unit_cents: number;
}) {
  const { supplier, costCentre, category, project, terms } = JSON.parse(connection.config_json) as PurseDefaults;
  return JSON.stringify({
    title: `Stock reorder: ${purchase.item}`, supplier, currency: "USD", needDate: purchase.raised_at.slice(0, 10),
    location: purchase.location, costCentre, terms,
    lines: [{ description: purchase.item, quantity: String(purchase.quantity), unitMinor: purchase.unit_cents, category, project }],
  });
}

export async function purseDraftSender(env: Env, connection: PurseConnection) {
  const origin = purseOrigin(env, connection.origin);
  const endpoint = origin + "/api/purse/integration/requests";
  const token = await decryptSecret(env.ENCRYPTION_KEY, connection.secret_ciphertext).catch(() => {
    throw new ApiError(503, "purse_credentials_unavailable", "The connection could not be opened. Ask an owner to check the Purse connection.");
  });
  return async (purchaseId: string, body: string, estimateCents: number) => {
    try {
      const response = await request(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `linen-stock-${purchaseId}` },
        body,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return [400, 401, 403, 422].includes(response.status) ? null : undefined;
      }
      const result = await safeJson(response);
      const draft = result?.request;
      if (draft?.status === "draft" && draft.currency === "USD" && draft.totalMinor === estimateCents
        && typeof draft.id === "string" && /^[\x21-\x7e]{1,200}$/.test(draft.id)) return draft.id;
    } catch {
      // Any unconfirmed response leaves the exact original request available for replay.
    }
    return undefined;
  };
}
