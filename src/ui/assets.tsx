import { ActivityTimeline } from './work-activity';
import type {ActivityEntry} from '../features/work/activity';
import { LinkedTickets } from './work-relationships';
import { AssetFinancials } from './asset-financials';
import { AssetContracts } from "./asset-contracts";
import { AssetAudits } from "./asset-audits";
import { AssetTagLookup } from "./asset-tag-lookup";
import { StockRooms } from "./stock";
import { usePeopleLabels } from "./people-labels";
import { useState } from "react";
import { date, text, humanize, type RecordValue } from "./api";
import { useRemote } from "./state";
import { ActionForm } from "./forms";
import { Badge, Empty, ErrorNotice, Evidence, Facts, Hero, Loading, Notice } from "./primitives";
export function AssetsSpace({selectedId}:{selectedId?:string}) {
  const [custody, setCustody] = useState<string | null>(null);
  const list = useRemote<{ items: RecordValue[] }>("/assets"),
    people = useRemote<{ items: RecordValue[] }>("/people");
  const swaps = useRemote<{items:AssetSwap[]}>(selectedId ? null : '/asset-swaps');
  const refreshCustody = () => { list.refresh(); swaps.refresh(); };
  return (
    <>
      <Hero eyebrow="Devices & custody" title="Devices">
        <p className="lead">
          Know where things stand. A device record is not a handoff. Keep source identity, actual receipt
          and remaining responsibility distinct.
        </p>
      </Hero>
      {custody && (
        <Notice>
          Custody event recorded: <code>{custody}</code>. Use this actual
          receipt or return identity for the matching lifecycle duty.
        </Notice>
      )}
      {selectedId ? <a href="#/assets">All devices</a> : <AssetTagLookup />}
      {!selectedId && <AssetAudits onChanged={list.refresh} />}
      {!selectedId && <StockRooms people={people.data?.items ?? []} onChanged={list.refresh} />}
      {!selectedId && <AssetSwaps assets={list.data?.items ?? []} swaps={swaps} onChanged={refreshCustody} />}
      {list.loading ? (
        <Loading />
      ) : list.error ? (
        <ErrorNotice error={list.error} retry={list.refresh} />
      ) : list.data?.items.length ? (
        list.data.items.filter(asset=>!selectedId||asset.id===selectedId).map((asset) => (
          <section className="connection-record" key={text(asset.id)}>
            <div className="section-heading">
              <h2>{text(asset.serial)}</h2>
              <Badge value={asset.state} />
            </div>
            <Facts
              entries={[
                [
                  "Person",
                  people.data?.items.find((p) => p.id === asset.person_id)
                    ?.name ?? asset.person_id,
                ],
                ["Asset tag", asset.asset_tag],
                ["Location", asset.location],
                ["Source", asset.source],
                ["Last observed", date(asset.observed_at)],
              ]}
            />
            {asset.swap_return_open && asset.state==='returned' ? <Notice>Returned for a laptop swap. This device is held for wipe verification.</Notice> : <ActionForm
              title="Record a custody change"
              path={`/assets/${text(asset.id)}/commands`}
              defaults={{ revision: asset.revision }}
              fields={[
                {
                  name: "command",
                  label: "What happened?",
                  type: "select",
                  required: true,
                  options: [
                    "reserve",
                    "assign",
                    "loan",
                    "receive",
                    "return",
                    "repair",
                    "retire",
                    "dispose",
                    "missing",
                  ].filter(value => !asset.swap_return_open || ["return", "missing"].includes(value))
                    .map((value) => ({ value, label: humanize(value) })),
                },
                {
                  name: "personId",
                  label: "Person",
                  type: "select",
                  options: people.data?.items.map((p) => ({
                    value: text(p.id),
                    label: text(p.name),
                  })),
                },
                { name: "location", label: "Location" },
                {
                  name: "evidence",
                  label: "Actual evidence and source",
                  type: "textarea",
                  required: true,
                },
                { name: "certificatePartner", label: "ITAD partner", hint: "Required for disposal." },
                { name: "certificateStandard", label: "ITAD certification", type: "select", options: [
                  { value: "R2v3", label: "R2v3" }, { value: "e-Stewards", label: "e-Stewards" },
                ] },
                { name: "certificateReference", label: "Disposal certificate URL", hint: "Link to the partner’s actual certificate over HTTPS. Kept with the disposal receipt." },
              ]}
              onSaved={(result) => {
                setCustody(text(result.custodyEventId));
                refreshCustody();
              }}
            />}
            <AssetContracts assetId={text(asset.id)} />
            <AssetFinancials assetId={text(asset.id)} />
            <LinkedTickets kind="asset" targetId={text(asset.id)} />
            <AssetHistory key={`${asset.id}:${asset.revision}`} assetId={text(asset.id)} />
            <Evidence value={asset} />
          </section>
        ))
      ) : (
        <Empty title="No devices recorded.">
          Add a real device source; do not infer custody from an imported
          assignment.
        </Empty>
      )}
      <ActionForm
        title="Record a device"
        path="/assets"
        fields={[
          { name: "serial", label: "Unique serial number", required: true },
          { name: "assetTag", label: "Asset tag" },
          {
            name: "source",
            label: "Authoritative device source",
            required: true,
          },
          { name: "location", label: "Current location" },
          { name: "procured", label: "Procured, awaiting physical receipt", type: "checkbox", hint: "The source above must identify the purchase record. Leave unchecked for an observed stock record." },
        ]}
        onSaved={list.refresh}
      />
    </>
  );
}

function AssetHistory({ assetId }: { assetId: string }) {
  const history = useRemote<{items:RecordValue[];events:ActivityEntry[]}>(`/assets/${assetId}/history`);
  const personName = usePeopleLabels();
  return <details className="evidence">
    <summary>Serial-level custody history</summary>
    {history.data?.events&&<ActivityTimeline entries={history.data.events} label="Asset activity"/>}
    {history.loading ? <Loading /> : history.error ? <ErrorNotice error={history.error} retry={history.refresh} />
      : history.data?.items.map(event => {
        const certificate = event.certificate as RecordValue | null;
        return <section key={text(event.id)}>
          <h3>{humanize(event.kind)}</h3>
          <Facts entries={[["Recorded by",personName(event.actor_id)],["When",date(event.created_at)],
            ["Person",event.person_id],["Evidence",event.evidence],
            ["Receipt or return ID", event.kind === "receive" || event.kind === "return" ? event.id : null]]} />
          {certificate && <p>{text(certificate.partner)} · {text(certificate.standard)} · {" "}
            <a href={text(certificate.reference)} target="_blank" rel="noreferrer">ITAD disposal certificate</a></p>}
        </section>;
      })}
  </details>;
}


type AssetSwap = {
  id: string;
  workId: string;
  title: string;
  revision: number;
  personId?: string;
  reason?: string;
  returnDuty?: {
    assetId: string;
    serial: string | null;
    replacementSerial: string | null;
    state: string;
    assetState: string | null;
    revision: number;
    reason?: string;
    canWriteOff: boolean;
  };
};

function AssetSwaps({assets,swaps,onChanged}:{
  assets:RecordValue[];swaps:ReturnType<typeof useRemote<{items:AssetSwap[]}>>;onChanged:()=>void;
}) {
  const options = (items:RecordValue[]) => items.map(asset => ({value:text(asset.id),label:text(asset.serial)}));
  const available = assets.filter(asset => !asset.person_id && !asset.swap_return_open && ['stock','returned'].includes(text(asset.state)));
  return <section className="connection-record" aria-labelledby="laptop-swaps">
    <h2 id="laptop-swaps">Laptop swaps</h2>
    {swaps.loading && <Loading />}
    {swaps.error ? <ErrorNotice error={swaps.error} retry={swaps.refresh} /> : null}
    {swaps.data?.items.length === 0 && <p>Hardware requests for desk-pickup laptop swaps appear here.</p>}
    {swaps.data?.items.map(swap => {
      const duty=swap.returnDuty;
      const held=assets.filter(asset => asset.person_id===swap.personId && !asset.swap_return_open
        && ['assigned','received','repair','missing'].includes(text(asset.state)));
      return <article key={swap.id} className="connection-record" aria-label={swap.title}>
        <div className="section-heading">
          <h3><a href={`#/work/${swap.workId}`}>{swap.title}</a></h3>
          <Badge value={duty?.state==='done'?'closed':'open'} />
        </div>
        {duty ? <>
          <p>Replacement picked up{duty.replacementSerial && ` · ${duty.replacementSerial}`}</p>
          <p>{duty.state==='done'?'Old laptop written off':duty.assetState==='returned'
            ?'Old laptop returned. Wipe verification remains open.':'Old laptop return is open.'}
            {duty.serial && <> · <a href={`#/assets/${duty.assetId}`}>{duty.serial}</a></>}
          </p>
          {duty.reason && <Facts entries={[["Write-off reason",duty.reason]]} />}
          {duty.canWriteOff && <ActionForm title="Write off old laptop" path={`/asset-swaps/${swap.id}/write-off`}
            defaults={{revision:duty.revision}} onSaved={onChanged} submit="Record write-off"
            explanation="Record why this laptop cannot be returned. This closes its return duty."
            fields={[{name:'reason',label:'Write-off reason',type:'textarea',required:true}]} />}
        </> : swap.reason ? <p>{swap.reason}</p> : swap.personId && <>
          {available.length && held.length ? <ActionForm title="Record replacement pickup" path={`/asset-swaps/${swap.id}/pickup`}
            defaults={{revision:swap.revision}} onSaved={onChanged} submit="Record pickup"
            fields={[
              {name:'oldAssetId',label:'Old laptop',type:'select',required:true,options:options(held)},
              {name:'replacementAssetId',label:'Replacement laptop',type:'select',required:true,options:options(available)},
              {name:'evidence',label:'Desk pickup receipt evidence',type:'textarea',required:true},
            ]} /> : <p>{held.length?'Record an available replacement in stock before pickup.':'Record the old laptop in this employee’s custody before pickup.'}</p>}
        </>}
      </article>;
    })}
  </section>;
}
