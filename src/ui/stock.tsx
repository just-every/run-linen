import { date, text, type RecordValue } from "./api";
import { useRemote } from "./state";
import { ActionForm } from "./forms";
import { Badge, ErrorNotice, Facts, Loading, Notice } from "./primitives";

type Purchase = RecordValue & { id: string; quantity: number; estimate_cents: number; unit_cents: number; buyer: string; state: string; order_reference: string | null; purse_reference: string | null; purse_unconfirmed: boolean; purse_rejected: boolean };
type Line = RecordValue & { id: string; location: string; item: string; kind: string; on_hand: number; threshold: number; reorder_quantity: number; unit_cents: number; buyer: string; revision: number; belowThreshold: boolean; purchases: Purchase[] };
type PurseConnection = { configured: boolean; canConfigure: boolean; origin: string | null; revision: string | null };
const usd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const buyers = ["Purse", "CDW", "Apple Business", "Dell"].map((value) => ({ value, label: value }));
const stateText: Record<string, string> = {
  raised: "Raised in Linen, not sent", ordered: "Ordered by hand with the buyer", cancelled: "Cancelled", received: "Received into stock",
};

export function StockRooms({ people, onChanged }: { people: RecordValue[]; onChanged: () => void }) {
  const lines = useRemote<{ items: Line[] }>("/stock-lines");
  const purse = useRemote<PurseConnection>("/stock-purchases/purse");
  const changed = () => { lines.refresh(); onChanged(); };
  return <section className="connection-record">
    <div className="section-heading"><h2>Stock rooms</h2></div>
    <p>Allocating stock at or below the reorder threshold raises a purchase request. For stock bought through a connected Purse, Linen sends a draft for the requester to review and submit.</p>
    {purse.data?.canConfigure && <PurseSetup connection={purse.data} onSaved={purse.refresh} />}
    {lines.loading ? <Loading /> : <ErrorNotice error={lines.error} retry={lines.refresh} />}
    {lines.data?.items.map((line) => <StockLine key={`${line.id}:${line.revision}`} line={line} people={people} purseConfigured={purse.data?.configured ?? false} onChanged={changed} />)}
    <ActionForm title="Add a stock line" path="/stock-lines" submit="Add stock line" onSaved={lines.refresh}
      transform={({ unitEstimateUsd, ...values }) => ({ ...values, unitCents: Math.round(Number(unitEstimateUsd) * 100) })}
      fields={[
        { name: "location", label: "Stock location", required: true },
        { name: "item", label: "Item", required: true, hint: "One line per item at this location, ignoring case and extra spaces." },
        { name: "kind", label: "Kind", type: "select", required: true, options: [{ value: "accessory", label: "Accessory" }, { value: "device", label: "Device" }] },
        { name: "onHand", label: "Counted on hand", type: "number", required: true },
        { name: "threshold", label: "Reorder threshold", type: "number", required: true, hint: "A request is raised when the count falls to or below this number." },
        { name: "reorderQuantity", label: "Reorder quantity", type: "number", required: true },
        { name: "unitEstimateUsd", label: "Unit estimate (USD)", type: "number", required: true, hint: "Kept in whole cents." },
        { name: "buyer", label: "Buy from", type: "select", required: true, options: buyers },
      ]} />
  </section>;
}

function PurseSetup({ connection, onSaved }: { connection: PurseConnection; onSaved: () => void }) {
  return <>
    {connection.origin && <p>Purse destination <code>{connection.origin}</code></p>}
    <ActionForm key={connection.revision ?? "unconfigured"} title={connection.configured ? "Update Purse connection" : "Connect Purse"}
      path="/stock-purchases/purse" method="PUT" submit="Save Purse connection" onSaved={onSaved}
      explanation="Create a purchase-request token in Purse Settings for an active requester. Use the supplier ID and purchasing codes from Purse. Stock location names must match Purse locations. The need date is the day Linen raises the request."
      fields={[
        { name: "origin", label: "Purse origin", value: connection.origin ?? "", required: true },
        { name: "token", label: "Purse integration token", type: "password", required: true },
        { name: "supplier", label: "Purse supplier ID", required: true },
        { name: "costCentre", label: "Purse cost centre", required: true },
        { name: "category", label: "Purse category", required: true },
        { name: "project", label: "Purse project", required: true },
        { name: "terms", label: "Supplier terms", required: true },
      ]} />
    {connection.configured && <ActionForm title="Disconnect Purse" path="/stock-purchases/purse" method="DELETE" submit="Disconnect Purse" fields={[]} onSaved={onSaved}
      explanation="Disconnecting stops new deliveries. Check Purse for any drafts awaiting confirmation." />}
  </>;
}

function StockLine({ line, people, purseConfigured, onChanged }: { line: Line; people: RecordValue[]; purseConfigured: boolean; onChanged: () => void }) {
  return <article aria-label={`${line.item} at ${line.location}`}>
    <h3>{line.item} at {line.location} {line.belowThreshold && <Badge value="at or below threshold" />}</h3>
    <Facts entries={[["Counted on hand", line.on_hand], ["Reorder threshold", line.threshold], ["Reorder quantity", line.reorder_quantity],
      ["Unit estimate", usd(line.unit_cents)], ["Buy from", line.buyer], ["Kind", line.kind]]} />
    {line.on_hand > 0 && <ActionForm title="Allocate from stock" path={`/stock-lines/${line.id}/allocate`} submit="Allocate" defaults={{ revision: line.revision }} onSaved={onChanged}
      fields={[
        { name: "personId", label: "Person", type: "select", required: true, options: people.map((p) => ({ value: text(p.id), label: text(p.name) })) },
        { name: "quantity", label: "Quantity", type: "number", required: true, value: 1 },
        { name: "evidence", label: "Handoff evidence", type: "textarea", required: true },
      ]} />}
    {line.purchases.map((purchase) => <PurchaseRequest key={`${purchase.id}:${purchase.state}`} line={line} purchase={purchase} purseConfigured={purseConfigured} onChanged={onChanged} />)}
  </article>;
}

function PurchaseRequest({ line, purchase, purseConfigured, onChanged }: { line: Line; purchase: Purchase; purseConfigured: boolean; onChanged: () => void }) {
  const purse = purchase.buyer === "Purse";
  const raised = purchase.state === "raised";
  const status = raised && purchase.purse_reference ? "Draft created in Purse" :
    raised && purchase.purse_unconfirmed ? "Awaiting Purse confirmation" : stateText[purchase.state] ?? purchase.state;
  return <article aria-label={`Purchase request for ${line.item} at ${line.location}`}>
    <h4>Purchase request <Badge value={purchase.state} /></h4>
    <p role="status">{status}</p>
    <Facts entries={[["Quantity", purchase.quantity], ["Estimate", `${usd(purchase.estimate_cents)} (${purchase.quantity} × ${usd(purchase.unit_cents)})`],
      ["Buyer", purchase.buyer], ["Raised", date(purchase.raised_at)], ["Purse draft reference", purchase.purse_reference],
      ["Order reference", purchase.order_reference], ["Reason", purchase.reason]]} />
    {raised && !purse && <Notice>Not sent to {purchase.buyer}. Place the order with the buyer and record its reference here.</Notice>}
    {raised && purse && purchase.purse_rejected && <Notice>Purse declined the draft. Check the connection and purchasing codes, then send it again.</Notice>}
    {raised && purse && !purseConfigured && !purchase.purse_reference && <Notice>An owner can connect Purse to send this request.</Notice>}
    {purchase.purse_unconfirmed && <Notice>Check Purse for the draft. {raised && "Retrying this request uses the original request identity."}</Notice>}
    {raised && purse && purseConfigured && !purchase.purse_reference && <ActionForm title={purchase.purse_unconfirmed ? "Retry Purse delivery" : "Send to Purse"}
      path={`/stock-purchases/${purchase.id}/send`} submit={purchase.purse_unconfirmed ? "Retry delivery" : "Send draft"} fields={[]}
      savedNotice="Purse delivery status updated." onSaved={onChanged} />}
    {raised && <ActionForm title="Record the order" path={`/stock-purchases/${purchase.id}/order`} submit="Record order" onSaved={onChanged}
      explanation={purchase.purse_unconfirmed ? "Check Purse for the draft before placing a separate order." : undefined}
      fields={[{ name: "orderReference", label: `${purchase.buyer} order reference`, required: true }]} />}
    {purchase.state === "ordered" && <ActionForm title="Receive into stock" path={`/stock-purchases/${purchase.id}/receive`} submit="Receive" onSaved={onChanged}
      fields={[{ name: "evidence", label: "Receipt evidence", type: "textarea", required: true }]} />}
    {(raised || purchase.state === "ordered") && <ActionForm title="Cancel the request" path={`/stock-purchases/${purchase.id}/cancel`} submit="Cancel request" onSaved={onChanged}
      explanation={purse && (purchase.purse_reference || purchase.purse_unconfirmed) ? "This records the cancellation in Linen. Review the draft in Purse separately." : undefined}
      fields={[{ name: "reason", label: "Reason", type: "textarea", required: true }]} />}
  </article>;
}
