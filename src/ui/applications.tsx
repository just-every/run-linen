import {ApprovalDelegation} from './approval-delegation';
import { CatalogApprovalEditor } from './catalog-approval-editor';
import type {StageDef} from '../features/work/approval-config';
import { CatalogFormEditor } from './catalog-form-editor';
import { CatalogTaskPlanEditor } from './catalog-task-plan-editor';
import { CatalogAudienceEditor, CatalogItemCreate, CatalogValues } from './catalog-item-admin';
import type { CatalogTask } from '../features/work/catalog-task-plan';
import type { CatalogForm } from '../features/work/catalog-form-schema';
import { useRemote,useSession } from './state';
import { text,type RecordValue } from './api';
import { ApplicationEditor } from './application-editor';
import { ActionForm } from './forms';
import { ErrorNotice,Facts,Loading } from './primitives';
import type { ApplicationEntitlement } from '../features/work/application-schema';
import { useDepartments,departmentField } from './departments';
export function seatCost(value:{costCents:number;billingPeriod:string}) {
  return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value.costCents/100)+' / '+value.billingPeriod;
}
export function Applications() {
  const apps=useRemote<{items:RecordValue[]}>('/applications'),members=useRemote<{id:string;name:string;active:number}[]>('/members'),{session}=useSession();
  const owner=session.principal.roles.includes('owner');
  const departments=useDepartments();
  const catalog=useRemote<{items:{id:string;name:string;nameEsUS?:string|null;revision:number;departmentId?:string|null;form:CatalogForm;approvals?:StageDef[];requires_manager?:number;managerApproval?:StageDef|null;tasks?:CatalogTask[];audience?:{department:string[];location:string[];employmentType:string[]}}[]}>(owner?'/catalog':null);
  return <section role="region" aria-label="Application registry" className="history">
    <h2>Application registry</h2><p>Record who owns each application, its entitlements and the quoted cost per seat.</p>
    {owner&&<p><a href="#/access-reviews">Quarterly access reviews</a></p>}
    <ErrorNotice error={apps.error??members.error} retry={apps.refresh}/>
    <ErrorNotice error={departments.error} retry={departments.refresh}/>
    {owner&&members.data&&<details className="action-disclosure"><summary>Register application</summary><ApplicationEditor members={members.data} onSaved={apps.refresh}/></details>}
    {owner&&members.data&&<ApprovalDelegation members={members.data}/>}
    {owner&&members.data&&<CatalogItemCreate members={members.data} onSaved={catalog.refresh}/>}
    {owner&&<CatalogValues onChanged={catalog.refresh}/>}
    {owner&&<details className="action-disclosure"><summary>Manage approval chains</summary><ErrorNotice error={catalog.error} retry={catalog.refresh}/>{catalog.data?.items.map(item=><details className="action-disclosure" key={item.id}><summary>{item.name}</summary><CatalogApprovalEditor key={item.id+':'+item.revision} item={item} onSaved={catalog.refresh}/></details>)}</details>}
    {owner&&<details className="action-disclosure"><summary>Manage catalog task plans</summary><ErrorNotice error={catalog.error} retry={catalog.refresh}/>{catalog.data?.items.map(item=><details className="action-disclosure" key={item.id}><summary>{item.name}</summary><CatalogTaskPlanEditor key={item.id+':'+item.revision} item={item} onSaved={catalog.refresh}/></details>)}</details>}
    {owner&&<details className="action-disclosure"><summary>Manage catalog forms</summary><ErrorNotice error={catalog.error} retry={catalog.refresh}/>{catalog.data?.items.map(item=><details className="action-disclosure" key={item.id}><summary>{item.name}</summary><CatalogFormEditor key={item.id+':'+item.revision} item={item} onSaved={catalog.refresh}/></details>)}</details>}
    {owner&&<details className="action-disclosure"><summary>Manage catalog audiences</summary><ErrorNotice error={catalog.error} retry={catalog.refresh}/>{catalog.data?.items.map(item=><details className="action-disclosure" key={item.id}><summary>{item.name}</summary><CatalogAudienceEditor key={item.id+':'+item.revision} item={item} onSaved={catalog.refresh}/></details>)}</details>}
    {apps.loading?<Loading/>:apps.data?.items.map(app=>{
      const data=app.data as RecordValue;
      return <article className="connection-record" key={`${text(app.id)}:${app.revision}`}>
        <h3>{text(data.name)}</h3>
        <Facts entries={[["Owner",members.data?.find(m=>m.id===app.ownerId)?.name||app.ownerId],["Connector",data.connector],["Data sensitivity",data.sensitivity],["Recorded approvers",(data.approverIds as string[]).map(id=>members.data?.find(m=>m.id===id)?.name||id).join(', ')||'None recorded']]}/>
        {(data.entitlements as ApplicationEntitlement[]).map(e=><fieldset key={e.id} aria-label={e.name}><legend>{e.name}</legend><p>{seatCost(e)}</p><p>{e.target}</p>
          {owner&&!departments.loading&&!departments.error&&<ActionForm title="Offer in catalog" path="/catalog" defaults={{kind:'access',applicationId:app.id,entitlementId:e.id}} fields={[{name:'name',label:'Catalog service name',required:true},departmentField(departments.data?.items??[]),{name:'requiresManager',label:'Require existing manager approval',type:'checkbox'}]}/>}
        </fieldset>)}
        {owner&&members.data&&<details className="action-disclosure"><summary>Edit application</summary><ApplicationEditor existing={app} members={members.data} onSaved={apps.refresh}/></details>}
      </article>;
    })}
  </section>;
}
export function RequestedApplications({workId}:{workId:string}) {
  const saved=useRemote<{items:{entitlementName:string;costCents:number;billingPeriod:string}[]}>(`/work/${workId}/application-services`,5000);
  if(saved.error)return <ErrorNotice error={saved.error} retry={saved.refresh}/>;
  if(!saved.data?.items.length)return null;
  return <section role="region" aria-label="Requested applications"><h2>Requested applications</h2>{saved.data.items.map((s,i)=><article className="connection-record" key={i}><h3>{s.entitlementName}</h3><p>{seatCost(s)}</p><p>Recorded at request time. This is a seat-cost estimate, not a charge or confirmed access.</p></article>)}</section>;
}
