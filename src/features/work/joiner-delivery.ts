import { ApiError, now, requiredString } from "../../platform/http";
import { historyEventStatement, registeredHistory } from "../history/event";
import { permit, type WorkContext } from "./core";
import { workDepartmentStaffSql, workReadSql } from "./department-spaces";
import { currentWorkPrincipal } from "./identity";

// Assigned IT staff can see the physical duty within their department scope.
// Staff with existing access to the ticket retain their physical handoff authority.
const deliveryRole = (duty: string) => `(
  EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value='owner')
  OR (EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value='operator')
    AND (${workReadSql("r", "m")} OR (${duty}.owner_id=m.user_id AND ${workDepartmentStaffSql("r", "m")})))
)`;

const joinerScope = (duty: string) => `
  JOIN work_lifecycle l ON l.workspace_id=${duty}.workspace_id AND l.id=${duty}.lifecycle_id
    AND l.work_id=${duty}.work_id AND l.person_id=${duty}.beneficiary_id AND l.kind='join'
  JOIN work_records r ON r.workspace_id=l.workspace_id AND r.id=l.work_id
  JOIN work_people p ON p.workspace_id=l.workspace_id AND p.id=l.person_id AND p.merged_into IS NULL
  JOIN memberships m ON m.workspace_id=l.workspace_id AND m.user_id=? AND m.active=1
`;
const personAvailable = `NOT EXISTS(SELECT 1 FROM work_erasure e WHERE e.workspace_id=p.workspace_id
  AND e.person_id IN (p.id, p.source||':'||p.source_id))`;
const assignedAsset = `a.person_id=l.person_id AND a.state<>'reserved'`;

// Apply the same live authority, cancellation and erasure checks at the write.
export const joinerDeliveryWriteScope = `EXISTS(
  SELECT 1 FROM work_obligations o
  ${joinerScope("o")}
  WHERE o.workspace_id=work_obligations.workspace_id AND o.id=work_obligations.id
    AND o.kind='device.deliver' AND l.cancelled_at IS NULL AND ${personAvailable} AND ${deliveryRole("o")}
)`;

async function deliveryRows(ctx: WorkContext, field: "lifecycle_id" | "id", value: string | null, manageOnly: boolean) {
  const {workspaceId, userId} = ctx.principal;
  return (await ctx.env.DB.prepare(`SELECT o.id, o.target, o.work_id, o.beneficiary_id, o.owner_id, o.state,
      o.revision, l.effective_at, o.delivery_tracking_number, o.delivery_exception, o.delivery_receipt_id,
      a.serial, p.name AS recipient, c.created_at AS received_at, l.cancelled_at,
      COALESCE(${assignedAsset}, 0) AS assigned, ${deliveryRole("o")} AS can_manage
    FROM work_obligations o
    ${joinerScope("o")}
    LEFT JOIN work_assets a ON a.workspace_id=o.workspace_id AND a.id=o.target
    LEFT JOIN work_custody c ON c.workspace_id=o.workspace_id AND c.id=o.delivery_receipt_id
      AND c.asset_id=o.target AND c.person_id=o.beneficiary_id AND c.kind='receive'
    WHERE o.workspace_id=? AND o.kind='device.deliver' AND (? IS NULL OR o.${field}=?)
      AND ${personAvailable} AND ${manageOnly ? deliveryRole("o") : workReadSql("r", "m")}
    ORDER BY l.effective_at, o.id`).bind(userId, workspaceId, value, value).all<{
      id: string; target: string; work_id: string; beneficiary_id: string; owner_id: string | null;
      state: string; revision: number; effective_at: string; serial: string | null; recipient: string;
      delivery_tracking_number: string | null; delivery_exception: string | null;
      delivery_receipt_id: string | null; received_at: string | null; cancelled_at: string | null;
      assigned: number; can_manage: number;
    }>()).results;
}

export async function listJoinerDeliveries(ctx: WorkContext, lifecycleId?: string) {
  await currentWorkPrincipal(ctx);
  permit(ctx, lifecycleId ? ["owner", "hr"] : ["owner", "operator"]);
  return (await deliveryRows(ctx, "lifecycle_id", lifecycleId ?? null, !lifecycleId)).map(row => ({
    id: row.id,
    assetId: row.target,
    serial: row.serial,
    recipient: row.recipient,
    startsAt: row.effective_at,
    state: row.state,
    revision: row.revision,
    trackingNumber: row.delivery_tracking_number,
    deliveryException: row.delivery_exception,
    receiptId: row.delivery_receipt_id,
    receivedAt: row.received_at,
    cancelled: !!row.cancelled_at,
    assigned: !!row.assigned,
    canManage: !!row.can_manage,
  }));
}

export async function requireJoinerDelivery(ctx: WorkContext, obligationId: string) {
  const [row] = await deliveryRows(ctx, "id", obligationId, true);
  if (!row) throw new ApiError(404, "not_found", "Laptop delivery not found");
  return row;
}

export async function recordJoinerTracking(ctx: WorkContext, obligationId: string, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ["owner", "operator"]);
  const row = await requireJoinerDelivery(ctx, obligationId);
  if (!row.assigned) throw new ApiError(422, "device_not_assigned", "Assign the device to the new hire first");
  if (!Number.isInteger(input.revision)) throw new ApiError(400, "invalid_field", "Delivery revision is required");
  const conflict = () => new ApiError(409, "revision_conflict", "Laptop delivery or its assignment changed. Reload the delivery.");
  if (input.revision !== row.revision) throw conflict();
  const trackingNumber = input.trackingNumber === undefined ? row.delivery_tracking_number
    : input.trackingNumber === null ? null : requiredString(input.trackingNumber, "Tracking number", 200);
  const deliveryException = input.deliveryException === undefined ? row.delivery_exception
    : input.deliveryException === null ? null : requiredString(input.deliveryException, "Delivery exception", 2000);
  const at = now(), db = ctx.env.DB, { workspaceId, userId } = ctx.principal;
  const [result] = await db.batch([
    db.prepare(`UPDATE work_obligations SET delivery_tracking_number=?, delivery_exception=?, revision=revision+1
      WHERE workspace_id=? AND id=? AND revision=? AND state IN ('pending','blocked')
        AND ${joinerDeliveryWriteScope}
        AND EXISTS(SELECT 1 FROM work_assets a WHERE a.workspace_id=work_obligations.workspace_id
          AND a.id=work_obligations.target AND a.person_id=work_obligations.beneficiary_id AND a.state<>'reserved')`)
      .bind(trackingNumber, deliveryException, workspaceId, obligationId, row.revision, userId),
    historyEventStatement(ctx, { action: "work.obligation_changed", target: row.id, workId: row.work_id, at, conditional: true,
      envelope: registeredHistory("work.obligation_changed", { kind: "task", id: row.id },
        { trackingNumber: row.delivery_tracking_number, deliveryException: row.delivery_exception, revision: row.revision },
        { trackingNumber, deliveryException, revision: row.revision + 1 }, { kind: "person", id: userId },
        [row.beneficiary_id, ...(row.owner_id ? [row.owner_id] : [])], "hr", at) }),
  ]);
  if (!result.meta.changes) throw conflict();
  return { id: row.id, trackingNumber, deliveryException, revision: row.revision + 1 };
}
