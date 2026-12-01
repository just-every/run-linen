import {useState,type FormEvent,type ReactNode} from 'react';
import type {TicketConfiguration} from '../platform/sandbox-tickets';
import {ErrorNotice,Notice} from './primitives';

type Choice={id:string;name:string};
type Options={departments:Choice[];groups:Choice[]};
type Save=(door:string,body:object)=>Promise<unknown>;
type Preview={reply:string;notification:{subject:string;body:string}|null;reason:string};
const choices=(values:string[])=>values.map(value=>({id:value,name:value}));
const fields=[
 {key:'kind',label:'ticket kind',values:choices(['request','service_request','incident','question'])},
 {key:'state',label:'ticket state',values:choices(['open','paused','closed','cancelled'])},
 {key:'priority',label:'priority',values:choices(['P1','P2','P3','P4'])},
 {key:'departmentId',label:'department'},
 {key:'groupId',label:'group'},
];

function TicketConditions({options,conditions={},sample=false}:{options:Options;conditions?:Record<string,string>;sample?:boolean}) {
 return <>{fields.map(({key,label,values})=><label key={key}>{sample?'Sample':'Match'} {label}
  <select name={key} defaultValue={conditions[key]??(sample&&key==='kind'?'request':sample&&key==='state'?'open':'')}>
   {(!sample||!['kind','state'].includes(key))&&<option value="">{sample?'None specified':'Any'}</option>}
   {(values??(key==='departmentId'?options.departments:options.groups)).map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
  </select>
 </label>)}</>;
}
function ticketConditions(form:FormData) {
 return Object.fromEntries(fields.map(({key})=>[key,form.get(key)]).filter(([,value])=>value));
}
function SandboxTicketForm({label,submit,children}:{label:string;submit:(form:FormData)=>Promise<unknown>;children:ReactNode}) {
 const [error,setError]=useState<unknown>(),[pending,setPending]=useState(false);
 async function send(event:FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const form=new FormData(event.currentTarget);
  setError(null);
  setPending(true);
  try {await submit(form);} catch(error) {setError(error);} finally {setPending(false);}
 }
 return <form className="inline-form" onSubmit={event=>void send(event)}>
  {children}<ErrorNotice error={error}/><button className="action secondary" disabled={pending}>{label}</button>
 </form>;
}

export function SandboxTickets({tickets,options,save,rehearse}:{
 tickets:TicketConfiguration;options:Options;save:Save;rehearse:(body:object)=>Promise<Preview>;
}) {
 const [preview,setPreview]=useState<Preview|null>(null);
 return <section aria-label="Ticket scenario and portal notification sandbox">
  <h3>Ticket scenarios and portal rules</h3>
  {(!tickets.scenarios.length||!tickets.portalRules.length)&&<Notice>
   Rehearsal needs an existing workspace scenario with a single public reply and a portal rule for public updates addressed to the requester.
  </Notice>}
  {tickets.scenarios.map(scenario=><details className="action-disclosure" key={scenario.id}>
   <summary>Edit ticket scenario: {scenario.name}</summary>
   <SandboxTicketForm label="Save sandbox ticket scenario" submit={form=>save('/ticket-configuration/scenario/'+scenario.id,{name:form.get('name'),reply:form.get('reply')})}>
    <label>Scenario name<input name="name" defaultValue={scenario.name} required maxLength={120}/></label>
    <label>Public reply<textarea name="reply" defaultValue={JSON.parse(scenario.steps_json).message.body} required maxLength={10000}/></label>
   </SandboxTicketForm>
  </details>)}
  {tickets.portalRules.map(rule=><details className="action-disclosure" key={rule.id}>
   <summary>Edit portal rule: {rule.name}</summary>
   <p>Public ticket updates to the requester · {rule.template.name} (revision {rule.template.revision})</p>
   <SandboxTicketForm label="Save sandbox portal rule" submit={form=>save('/ticket-configuration/portal-rule/'+rule.id,{
    name:form.get('name'),enabled:form.has('enabled'),conditions:ticketConditions(form),
   })}>
    <label>Portal rule name<input name="name" defaultValue={rule.name} required maxLength={120}/></label>
    <label className="checkbox-field"><input name="enabled" type="checkbox" defaultChecked={Boolean(rule.enabled)}/>Enable requester portal notification</label>
    <TicketConditions options={options} conditions={JSON.parse(rule.conditions_json)}/>
   </SandboxTicketForm>
  </details>)}
  {!!tickets.scenarios.length&&!!tickets.portalRules.length&&<details className="action-disclosure">
   <summary>Rehearse ticket scenario and portal rule</summary>
   <p>Preview a staff reply and the selected rule using a sample ticket and requester. Live delivery also checks ticket access and notification preferences.</p>
   <SandboxTicketForm label="Rehearse ticket and notification" submit={async form=>{
    setPreview(null);
    setPreview(await rehearse({scenarioId:form.get('scenarioId'),ruleId:form.get('ruleId'),sample:ticketConditions(form)}));
   }}>
    <label>Scenario to rehearse<select name="scenarioId" required><option value="">Choose a scenario</option>{tickets.scenarios.map(scenario=><option value={scenario.id} key={scenario.id}>{scenario.name}</option>)}</select></label>
    <label>Portal rule to rehearse<select name="ruleId" required><option value="">Choose a portal rule</option>{tickets.portalRules.map(rule=><option value={rule.id} key={rule.id}>{rule.name}</option>)}</select></label>
    <TicketConditions options={options} sample/>
   </SandboxTicketForm>
   {preview&&<section aria-label="Ticket rehearsal result" aria-live="polite" style={{overflowWrap:'anywhere'}}>
    <h4>Sample ticket reply</h4><p>{preview.reply}</p>
    <h4>Sample requester inbox</h4>
    {preview.notification?<><p><strong>{preview.notification.subject}</strong></p><p>{preview.notification.body}</p></>:<p>{preview.reason}</p>}
    <Notice>Rehearsal completed without changing live tickets or delivering notifications.</Notice>
   </section>}
  </details>}
 </section>;
}
