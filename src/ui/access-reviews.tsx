import { date } from './api';
import { ActionForm } from './forms';
import { Empty, ErrorNotice, Hero, Loading } from './primitives';
import { useRemote, useSession } from './state';

interface Review {
  id: string;
  applicationName: string;
  scheduledOn: string;
  openedAt: string;
  reviewerName: string;
  assignedToYou: boolean;
  historical: boolean;
}

interface ReviewItem {
  id: string;
  entitlementName: string;
  beneficiaryName: string;
  decidedAt: string | null;
  status: 'awaiting_decision' | 'certified' | 'removal_pending' | 'removal_verified';
  execution: {state?:string; observedAt?:string} | null;
}

const labels = {
  awaiting_decision: 'Awaiting decision',
  certified: 'Access certified',
  removal_pending: 'Removal pending',
  removal_verified: 'Removal verified',
  awaiting_decisions: 'Awaiting decisions',
  removals_pending: 'Removals pending',
  complete: 'Complete',
};

export function AccessReviewDecisionLink() {
  const {session} = useSession();
  const reviews = useRemote<{items:Review[]}>('/access-reviews');
  if (!reviews.data?.items.length && !session.principal.roles.includes('owner')) return null;
  return <p><a href="#/access-reviews">Quarterly access reviews</a></p>;
}

export function AccessReviewSpace({ selectedId }: {selectedId?:string}) {
  const {session} = useSession(), owner = session.principal.roles.includes('owner');
  const reviews = useRemote<{items:Review[]}>(selectedId ? null : '/access-reviews',10000);
  const review = useRemote<Review & {state:'awaiting_decisions'|'removals_pending'|'complete'; items:ReviewItem[]}>(
    selectedId ? `/access-reviews/${selectedId}` : null,10000);
  if (!selectedId) return <>
    <Hero title="Quarterly access reviews">
      <p className="lead">App owners review the entitlements Linen has recorded and independently verified.</p>
    </Hero>
    {owner && <ReviewSchedules onOpened={reviews.refresh}/>}
    <section className="history" aria-label="Access reviews">
      <h2>Review history</h2>
      <ErrorNotice error={reviews.error} retry={reviews.refresh}/>
      {reviews.loading ? <Loading/> : reviews.data?.items.length ? <div className="record-list">
        {reviews.data.items.map(item=><a className="record-row" key={item.id} href={`#/access-reviews/${item.id}`}>
          <span><strong>{item.applicationName}</strong><small>{item.scheduledOn} · {item.reviewerName}</small></span>
        </a>)}
      </div> : <Empty title="No reviews assigned yet.">Scheduled reviews appear here when they open.</Empty>}
    </section>
  </>;
  const record = review.data;
  return <>
    <a className="back-link" href="#/access-reviews">Quarterly access reviews</a>
    <ErrorNotice error={review.error} retry={review.refresh}/>
    {review.loading ? <Loading/> : record && <>
      <Hero title={`${record.applicationName} access review`}>
        <p className="lead">{labels[record.state]} · {record.scheduledOn}</p>
        <p>Assigned reviewer {record.reviewerName}. Opened {date(record.openedAt)}.</p>
        {record.historical && <p>Restored review. Decisions and removals are read-only.</p>}
        <a className="action secondary" href={`/api/v1/access-reviews/${record.id}/export`}>Download audit record (JSON)</a>
      </Hero>
      <section className="history" aria-label="Entitlements under review">
        <h2>Entitlements under review</h2>
        {!record.items.length && <p>No verified entitlements were recorded for this review.</p>}
        {record.items.map(item=>{
          const path = `/access-reviews/${record.id}/items/${item.id}`;
          return <article className="connection-record" key={item.id}>
            <h3>{item.beneficiaryName} · {item.entitlementName}</h3>
            <p>{labels[item.status]}{item.decidedAt && ` · ${date(item.decidedAt)}`}</p>
            {!record.historical && item.status==='awaiting_decision' && record.assignedToYou && <ActionForm title="Record decision"
              path={path+'/decision'} fields={[{name:'decision',label:'Access decision',type:'select',required:true,
                options:[{value:'certify',label:'Certify access'},{value:'remove',label:'Flag for removal'}]}]}
              submit="Record decision" onSaved={review.refresh}/>}
            {item.status==='removal_pending' && <p>
              {item.execution?.state==='effect_verified' ? 'The provider result is recorded. Independent workflow verification is pending.'
                : item.execution ? 'Execution status: '+item.execution.state?.replaceAll('_',' ') : 'Waiting for a standing removal grant and execution.'}
            </p>}
            {!record.historical && item.status==='removal_pending' && !item.execution && owner && <RemovalGrant path={path} onQueued={review.refresh}/>}
            {!record.historical && item.status==='removal_pending' && item.execution?.state==='effect_verified' && owner &&
              <ActionForm title="Verify removal" path={path+'/verify'} fields={[]} submit="Check independent readback" onSaved={review.refresh}/>}
            {item.execution?.observedAt && <p>Readback recorded {date(item.execution.observedAt)}.</p>}
          </article>;
        })}
      </section>
    </>}
  </>;
}

function ReviewSchedules({onOpened}:{onOpened:()=>void}) {
  const apps = useRemote<{items:{id:string;data:{name:string}}[]}>('/applications');
  const schedules = useRemote<{items:{applicationId:string;nextOn:string}[]}>('/access-review-schedules',10000);
  const available = apps.data?.items.filter(app=>!schedules.data?.items.some(schedule=>schedule.applicationId===app.id))??[];
  return <section className="history" aria-label="Review schedules">
    <h2>Review schedules</h2>
    <ErrorNotice error={apps.error??schedules.error} retry={()=>{apps.refresh();schedules.refresh();}}/>
    {schedules.data?.items.map(schedule=><p key={schedule.applicationId}>
      {apps.data?.items.find(app=>app.id===schedule.applicationId)?.data.name??schedule.applicationId} · Next review {schedule.nextOn} (UTC)
    </p>)}
    {!!available.length && schedules.data && <ActionForm title="Schedule a quarterly review" path="/access-review-schedules"
      explanation="On each scheduled date, the current application owner receives a review in Decisions."
      fields={[{name:'applicationId',label:'Application',type:'select',required:true,
        options:available.map(app=>({value:app.id,label:app.data.name}))},{name:'firstOn',label:'First review date (UTC)',type:'date',required:true}]}
      submit="Schedule review" onSaved={schedules.refresh}/>}
    {!apps.loading && !apps.error && !apps.data?.items.length &&
      <p>Register an application in <a href="#/connections">Connections &amp; setup</a> to schedule its review.</p>}
    {!!schedules.data?.items.length && <ActionForm title="Open due reviews" path="/access-review-schedules/process" fields={[]}
      explanation="Linen also opens due reviews automatically." submit="Open due reviews" onSaved={()=>{schedules.refresh();onOpened();}}/>}
  </section>;
}

function RemovalGrant({path,onQueued}:{path:string;onQueued:()=>void}) {
  const grants = useRemote<{items:{id:string;version:number;actorName:string}[]}>(path+'/grants');
  return <>
    <ErrorNotice error={grants.error} retry={grants.refresh}/>
    {grants.data?.items.length ? <ActionForm title="Queue removal" path={path+'/removal'} fields={[{
      name:'grant',label:'Standing removal grant',type:'select',required:true,
      options:grants.data.items.map(grant=>({
        value:JSON.stringify([grant.id,grant.version]),label:`${grant.actorName} · ${grant.id} · v${grant.version}`,
      })),
    }]} transform={fields=>{
      const grant=grants.data?.items.find(g=>JSON.stringify([g.id,g.version])===fields.grant);
      if (!grant) throw Error('Choose a current removal grant.');
      return {grantId:grant.id,grantVersion:grant.version};
    }} submit="Queue removal" onSaved={onQueued}/> : grants.data &&
      <p>Configure a matching removal grant and verifier under <a href="#/grants">Standing authority</a>.</p>}
  </>;
}
