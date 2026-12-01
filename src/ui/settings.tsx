import { useState, type FormEvent } from 'react';
import { useMutation, useRemote, useSession } from './state';
import { ActionForm } from './forms';
import { ErrorNotice, Facts, Hero, Loading, Notice } from './primitives';
import { humanize, type RecordValue } from './api';
import { categories, priorities } from '../features/work/classification-policy';
import type { TicketWorkflowSettings as WorkflowSettings } from '../features/work/ticket-workflow';
import { useGroups } from './work-groups';

type WorkflowPreview = { matches: false } | { matches: true; groupName: string; leadName: string };

export function TicketWorkflowSettings() {
  const owner = useSession().session.principal.roles.includes('owner');
  const settings = useRemote<WorkflowSettings>(owner ? '/ticket-workflow' : null);
  return <>
    <Hero title="Ticket workflow"/>
    {owner ? <>
      <p className="lead">Route matching tickets to a support group and send its selected lead a portal notice.</p>
      <p>The rule runs at the first classification of an open, unassigned ticket in the shared desk. A service or configuration item’s support group takes priority. Publishing applies to future classifications.</p>
      <ErrorNotice error={settings.error} retry={settings.refresh}/>
      {settings.loading && <Loading label="Reading ticket workflow…"/>}
      {settings.data && <TicketWorkflowEditor settings={settings.data} onPublished={settings.refresh}/>}
      <WorkflowSupportGroups onChanged={settings.refresh}/>
    </> : <Notice>Only workspace owners can configure ticket workflows.</Notice>}
  </>;
}

function TicketWorkflowEditor({ settings, onPublished }: { settings: WorkflowSettings; onPublished: () => void }) {
  const { current, destinations } = settings;
  const mutation = useMutation();
  const [groupId, setGroupId] = useState(current?.groupId ?? '');
  const [leadId, setLeadId] = useState(current?.leadId ?? '');
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const leads = destinations.filter(destination => destination.groupId === groupId);
  const groups = new Map(destinations.map(destination => [destination.groupId, destination.groupName]));
  const selectedLead = leads.some(lead => lead.leadId === leadId) ? leadId : '';
  const categoryOptions = Object.keys(categories).map(value => <option key={value} value={value}>{humanize(value)}</option>);
  const priorityOptions = priorities.map(value => <option key={value}>{value}</option>);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const rule = { category: form.get('category'), priority: form.get('priority'), groupId, leadId: selectedLead };
    setPreview(null);
    const button = (event.nativeEvent as SubmitEvent).submitter;
    if (button?.getAttribute('value') === 'publish') {
      if (await mutation.mutate('/ticket-workflow/publish', { ...rule, expectedVersion: current?.version ?? 0 })) onPublished();
      return;
    }
    const sample = { category: form.get('sampleCategory'), priority: form.get('samplePriority') };
    const result = await mutation.mutate<WorkflowPreview>('/ticket-workflow/preview', { ...rule, sample });
    if (result) setPreview(result);
  }

  return <section aria-label="Ticket workflow rule">
    <h2>{current ? `Published version ${current.version}` : 'No workflow published'}</h2>
    {current && <p>{humanize(current.category)} · {current.priority} · {groups.get(current.groupId) ?? 'Destination unavailable'}</p>}
    {current && (!current.publishedBy || !destinations.some(d => d.groupId === current.groupId && d.leadId === current.leadId)) &&
      <Notice>Choose an active group lead and publish a new version to resume routing.</Notice>}
    {destinations.length === 0 ? <p>Add a support group and designate a lead below to start.</p> :
      <form className="inline-form" aria-label="Edit ticket workflow" onSubmit={submit} onChange={() => setPreview(null)}>
        <div className="field-grid">
          <label><span>Ticket category</span><select name="category" disabled={mutation.pending} defaultValue={current?.category ?? 'hardware'}>{categoryOptions}</select></label>
          <label><span>Ticket priority</span><select name="priority" disabled={mutation.pending} defaultValue={current?.priority ?? 'P1'}>{priorityOptions}</select></label>
          <label><span>Support group</span><select aria-label="Support group" required disabled={mutation.pending} value={groups.has(groupId) ? groupId : ''} onChange={event => {
            const nextGroup = event.target.value;
            const nextLeads = destinations.filter(destination => destination.groupId === nextGroup);
            setGroupId(nextGroup);
            setLeadId(nextLeads.length === 1 ? nextLeads[0].leadId : '');
          }}>
            <option value="">Choose a support group</option>
            {[...groups].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label><span>Notify group lead</span><select required disabled={mutation.pending} value={selectedLead} onChange={event => setLeadId(event.target.value)}>
            <option value="">Choose a group lead</option>
            {leads.map(lead => <option key={lead.leadId} value={lead.leadId}>{lead.leadName}</option>)}
          </select></label>
        </div>
        <fieldset className="field-grid" disabled={mutation.pending}>
          <legend>Sample ticket</legend>
          <label><span>Sample category</span><select name="sampleCategory" defaultValue={current?.category ?? 'hardware'}>{categoryOptions}</select></label>
          <label><span>Sample priority</span><select name="samplePriority" defaultValue={current?.priority ?? 'P1'}>{priorityOptions}</select></label>
        </fieldset>
        <div className="button-row">
          <button className="action secondary" value="preview" disabled={mutation.pending || !selectedLead}>Preview rule</button>
          <button className="action primary" value="publish" disabled={mutation.pending || !selectedLead}>Publish version {(current?.version ?? 0) + 1}</button>
        </div>
        <ErrorNotice error={mutation.error} retry={onPublished}/>
        {preview && <Notice>{preview.matches
          ? `This sample would route to ${preview.groupName} and send ${preview.leadName} a portal notice.`
          : 'This sample does not match the rule.'}</Notice>}
      </form>}
  </section>;
}

function WorkflowSupportGroups({ onChanged }: { onChanged: () => void }) {
  const groups = useGroups();
  const members = useRemote<{ id: string; name: string; active: number; roles_json: string }[]>('/members');
  const staff = (members.data ?? []).filter(member => member.active &&
    (JSON.parse(member.roles_json) as string[]).some(role => role === 'owner' || role === 'operator'));
  function refreshGroups() {
    groups.refresh();
    onChanged();
  }
  return <section className="history" aria-label="Support groups">
    <h2>Support groups</h2>
    <ErrorNotice error={groups.error || members.error}/>
    <ActionForm title="Add support group" path="/work-groups" submit="Create group" onSaved={refreshGroups}
      fields={[{ name: 'name', label: 'Group name', required: true }]}/>
    {(groups.data?.items ?? []).filter(group => !group.departmentId).map(group =>
      <ActionForm key={group.id} title={`Designate a lead for ${group.name}`} path={`/work-groups/${group.id}/members`}
        defaults={{ lead: true }} submit="Save group lead" onSaved={refreshGroups}
        fields={[{ name: 'userId', label: 'Group lead', type: 'select', required: true,
          options: staff.map(member => ({ value: member.id, label: member.name })) }]}/>)}
  </section>;
}

const usd = (cents: unknown) => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(cents)/100);
export function BillingSettings() {
  const plan = useRemote<RecordValue | null>('/billing/plan'), budget = useRemote<RecordValue | null>('/intelligence/budget'), mutation=useMutation();
  const [invoice,setInvoice]=useState<RecordValue|null>(null);
  async function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); const f=new FormData(event.currentTarget);
    const next=await mutation.mutate<RecordValue>('/billing/invoice-preview',{
      address:{street:f.get('street'),city:f.get('city'),state:f.get('state'),postalCode:f.get('postalCode'),country:'US'},
      tax:{applicable:f.get('applicable')==='on',rateBps:Math.round(Number(f.get('rate'))*100),taxableBps:Math.round(Number(f.get('taxable'))*100),jurisdiction:f.get('jurisdiction'),basis:f.get('basis')},
    });if(next)setInvoice(next);
  }
  return <>
    <Hero eyebrow="Workspace costs" title="Pricing & budgets"><p className="lead">Review agent seats, your monthly reasoning limit and an invoice estimate in USD.</p></Hero>
    <Notice>Agent seats include active owners, operators and HR agents. Requester-only and approver-only members are free. Prices and tax determinations come from your agreement; this preview does not take payment.</Notice>
    <ErrorNotice error={plan.error||budget.error}/>
    <div className="split">
      <section>
        <ActionForm title="Agent seat pricing" path="/billing/plan" method="PUT" defaults={{revision:plan.data?.revision??0}}
          fields={[{name:'name',label:'Plan name',required:true,value:String(plan.data?.plan_name??'')},{name:'agentSeatCents',label:'Monthly price per agent · USD cents',type:'number',required:true,value:Number(plan.data?.agent_seat_cents??0)}]}
          submit="Save seat pricing" onSaved={()=>{plan.refresh();setInvoice(null)}}/>
        <ActionForm title="Monthly reasoning budget" path="/intelligence/budget" method="PUT" fields={[{name:'limitUsd',label:'Monthly limit · USD',type:'number',required:true,value:Number(budget.data?.limit_usd??0)}]}
          explanation="Calendar months in UTC. Unknown provider charges stay reserved across month boundaries. An exhausted budget holds model research while ordinary ticket work continues."
          submit="Save monthly budget" onSaved={budget.refresh}/>
        {budget.data&&<Facts entries={[["Current month",String(budget.data.period_start??'').slice(0,7)],["Configured limit",usd(Number(budget.data.limit_usd)*100)],["Estimated spend",usd(Number(budget.data.spent_usd)*100)],["Reserved uncertain charges",usd(Number(budget.data.reserved_usd)*100)]]}/>}
      </section>
      <section aria-label="Invoice preview">
        <h2>Invoice preview</h2>
        <form onSubmit={preview} className="action-form">
          <label><span>Street address</span><input name="street" required autoComplete="street-address"/></label>
          <label><span>City</span><input name="city" required autoComplete="address-level2"/></label>
          <label><span>State · two-letter code</span><input name="state" required maxLength={2} pattern="[A-Z]{2}" autoComplete="address-level1"/></label>
          <label><span>ZIP code</span><input name="postalCode" required pattern="[0-9]{5}(-[0-9]{4})?" autoComplete="postal-code"/></label>
          <label className="checkbox-field"><input type="checkbox" name="applicable"/><span>Sales tax applies</span></label>
          <label><span>Combined sales tax rate · percent</span><input name="rate" type="number" min="0" max="100" step="0.01" required/></label>
          <label><span>Taxable portion · percent</span><input name="taxable" type="number" min="0" max="100" step="0.01" required/></label>
          <label><span>Tax jurisdiction</span><input name="jurisdiction" required/></label>
          <label><span>Tax determination and source</span><textarea name="basis" required/></label>
          <p className="fact-note">Enter the rate and taxable portion applicable to this address. For Texas data processing, consult the <a href="https://comptroller.texas.gov/taxes/publications/94-127.php" target="_blank" rel="noreferrer">Texas Comptroller’s guidance</a> and applicable local rate.</p>
          <button className="action primary" disabled={mutation.pending||!plan.data}>Preview invoice</button>
        </form>
        <ErrorNotice error={mutation.error}/>
        {invoice&&<section aria-label="Invoice estimate" className="history"><h3>{String(invoice.plan)} · {String(invoice.period)}</h3><Facts entries={[["Agent seats",invoice.seats],["Monthly price per agent",usd(invoice.agentSeatCents)],["Free requesters and approvers",invoice.freeMembers],["Seat subtotal",usd(invoice.subtotalCents)],["Taxable amount",usd(invoice.taxableCents)],["Sales tax",usd(invoice.taxCents)],["Total · USD",usd(invoice.totalCents)]]}/><p>{String(invoice.note)}</p></section>}
      </section>
    </div>
  </>;
}
