import { useState, type FormEvent } from 'react';
import type { CatalogForm } from '../features/work/catalog-form-schema';
import { fieldVisible } from '../features/work/catalog-form-schema';
import { ApiFailure, request, text, type RecordValue } from './api';
import { usePortalLocale, useRemote, useSession } from './state';
import { Fields } from './forms';
import { localInstant } from './local-time';
import { ErrorNotice, Facts, Notice } from './primitives';
const copy = {
  'en-US': {
    chooseService: 'Or choose a known service',
    explanation: 'You can also ask in the conversation. This optional selection preserves the same request.',
    service: 'Service', choose: 'Choose…', review: 'registration needs review',
    cost: 'Recorded request cost', submittedCost: 'Request cost', delivery: 'Expected delivery',
    unknown: 'Unknown', yes: 'Yes', no: 'No',
    quote: 'Vendor quote (PDF)', quoteTitle: 'Vendor quote', download: 'Download the quote', attached: 'Quote attached',
    quotePrivacy: 'Only you, the person it is for, their approver and the service owner can open it. Linen never reads the amount: enter the price in the form.',
    purpose: 'What do you need it for?', until: 'Needed until',
    expiryHint: 'Leave empty only when access does not have an expiry.',
    saving: 'Saving…', save: 'Save', submitted: 'Submitted catalog forms', revision: 'Catalog revision',
    estimate: 'Recorded at submission. This is an estimate, with fulfillment and verification shown separately.',
  },
  'es-US': {
    chooseService: 'O elige un servicio del catálogo',
    explanation: 'También puedes pedir ayuda en la conversación. Si eliges un servicio aquí, se agregará a la misma solicitud.',
    service: 'Servicio', choose: 'Elige una opción…', review: 'el registro requiere revisión',
    cost: 'Costo registrado de la solicitud', submittedCost: 'Costo de la solicitud', delivery: 'Entrega estimada',
    unknown: 'Se desconoce', yes: 'Sí', no: 'No',
    quote: 'Cotización del proveedor (PDF)', quoteTitle: 'Cotización del proveedor', download: 'Descargar la cotización', attached: 'Cotización adjunta',
    quotePrivacy: 'Solo tú, la persona que recibirá el servicio, quien debe aprobarlo y la persona a cargo del servicio pueden abrirla. Ingresa el precio en el formulario. Linen no lee el importe del PDF.',
    purpose: '¿Para qué lo necesitas?', until: '¿Hasta cuándo lo necesitas?',
    expiryHint: 'Deja este campo vacío solo si el acceso no tiene fecha de vencimiento.',
    saving: 'Guardando…', save: 'Guardar', submitted: 'Formularios del catálogo enviados', revision: 'Versión del catálogo',
    estimate: 'Datos registrados al enviar la solicitud. El cálculo es estimado. La entrega y la verificación se muestran por separado.',
  },
};

function optionLabel(field: CatalogForm['fields'][number], value: string, spanish: boolean) {
  const labels = field.optionLabelsEsUS;
  return spanish && labels && Object.hasOwn(labels, value) ? labels[value] : value;
}

type Item=RecordValue & {id:string;name:string;nameEsUS?:string|null;revision:number;form:CatalogForm};
/** The requester's vendor quote goes first as its own PDF upload; the submission then freezes it by hash. */
async function uploadQuote(workId:string,catalogId:string,file:File,csrf:string) {
  const response=await fetch(`/api/v1/work/${workId}/catalog-quote`,{method:'POST',credentials:'same-origin',
    headers:{'X-Linen-CSRF':csrf,'X-Filename':file.name,'X-Catalog-Id':catalogId,'Content-Type':file.type||'application/pdf'},body:file});
  if(!response.ok){const data=await response.json().catch(()=>null) as {error?:{code?:string;message?:string}}|null;
    throw new ApiFailure(response.status,data?.error?.code??'request_failed',data?.error?.message??`The quote could not be attached (${response.status}).`);}
}
export function CatalogRequestForm({items,workId,beneficiaryId,onSaved}:{items:RecordValue[];workId:string;beneficiaryId:string;onSaved:(r:RecordValue)=>void}) {
  const {session}=useSession(),[selected,setSelected]=useState(()=>new URLSearchParams(typeof location==='undefined'?'':location.hash.split('?')[1]).get('catalogId')??''),[answers,setAnswers]=useState<Record<string,string|number|boolean>>({});
  const [error,setError]=useState<unknown>(null),[pending,setPending]=useState(false),[quote,setQuote]=useState<File|null>(null);
  const locale=usePortalLocale(), spanish=locale==='es-US', labels=copy[locale];
  const item=items.find(c=>c.id===selected) as Item|undefined;
  const visible:Record<string,string|number|boolean>={};
  for(const field of item?.form.fields??[])if(fieldVisible(field,visible)&&answers[field.id]!==undefined)visible[field.id]=answers[field.id];
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();if(!item)return;setError(null);setPending(true);const data=new FormData(e.currentTarget),expiry=String(data.get('expiresAt')??'');
    try{if(quote)await uploadQuote(workId,item.id,quote,session.csrfToken);
      const result=await request<RecordValue>(`/work/${workId}/fulfilment`,{method:'POST',csrf:session.csrfToken,body:{catalogId:item.id,catalogRevision:item.revision,beneficiaryId,purpose:data.get('purpose'),...(expiry?{expiresAt:localInstant(expiry).instant}:{}),answers:visible}});onSaved(result);}
    catch(error){setError(error);}finally{setPending(false);}
  }
  return <details lang={locale} className="action-disclosure" data-action-path={`/work/${workId}/fulfilment`} open={Boolean(item&&new URLSearchParams(typeof location==='undefined'?'':location.hash.split('?')[1]).get('catalogId')===item.id)||undefined}><summary>{labels.chooseService}</summary>
    <form className="inline-form" onSubmit={submit}>
      <p>{labels.explanation}</p>
      <label>{labels.service}<select aria-label={labels.service} required name="catalogId" value={selected} onChange={e=>{setSelected(e.target.value);setAnswers({});setQuote(null);}}><option value="">{labels.choose}</option>{items.map(c=><option key={text(c.id)} value={text(c.id)}>{text((spanish && c.nameEsUS) || c.name)}{c.department_name?` · ${text(c.department_name)}`:''}{c.application?` · $${(Number((c.application as RecordValue).costCents)/100).toFixed(2)} / ${text((c.application as RecordValue).billingPeriod)}`:c.applicationUnavailable?` · ${labels.review}`:''}</option>)}</select></label>
      {item&&<><Facts entries={[[labels.cost,item.form.costCents===null?labels.unknown:new Intl.NumberFormat(locale,{style:'currency',currency:'USD'}).format(item.form.costCents/100)],[labels.delivery,item.form.deliveryHours===null?labels.unknown:`${item.form.deliveryHours} ${spanish?'horas corridas':'elapsed hours'}`]]}/>
      {item.form.fields.filter(f=>fieldVisible(f,visible)).map(f=><label key={f.id} className={f.type==='checkbox'?'checkbox-field':''}>
        <span>{(spanish && f.labelEsUS) || f.label}{f.required?' *':''}</span>
        {f.type==='select'?<select aria-label={(spanish && f.labelEsUS) || f.label} required={f.required} value={String(answers[f.id]??'')} onChange={e=>setAnswers({...answers,[f.id]:e.target.value})}><option value="">{labels.choose}</option>{f.options?.map(v=><option key={v} value={v}>{optionLabel(f,v,spanish)}</option>)}</select>
        :f.type==='textarea'?<textarea required={f.required} maxLength={4000} value={String(answers[f.id]??'')} onChange={e=>setAnswers({...answers,[f.id]:e.target.value})}/>
        :f.type==='checkbox'?<select aria-label={(spanish && f.labelEsUS) || f.label} required={f.required} value={answers[f.id]===undefined?'':String(answers[f.id])} onChange={e=>setAnswers(e.target.value===''?Object.fromEntries(Object.entries(answers).filter(([key])=>key!==f.id)):{...answers,[f.id]:e.target.value==='true'})}><option value="">{labels.choose}</option><option value="true">{labels.yes}</option><option value="false">{labels.no}</option></select>
        :<input type={f.type==='number'?'number':f.type==='date'?'date':'text'} step={f.type==='number'?'any':undefined} required={f.required} maxLength={4000} value={String(answers[f.id]??'')} onChange={e=>{const value=e.target.value;setAnswers(value===''?Object.fromEntries(Object.entries(answers).filter(([key])=>key!==f.id)):{...answers,[f.id]:f.type==='number'?Number(value):value});}}/>}
      </label>)}
      {item.form.quoteRequired&&<label><span>{labels.quote} *</span><input type="file" aria-label={labels.quote} accept="application/pdf,.pdf" onChange={e=>setQuote(e.target.files?.[0]??null)}/><small>{labels.quotePrivacy}</small></label>}</>}
      <Fields fields={[{name:'purpose',label:labels.purpose,type:'textarea',required:true},{name:'expiresAt',label:labels.until,type:'datetime-local',hint:labels.expiryHint}]}/>
      <ErrorNotice error={error}/><button className="action primary" disabled={pending}>{pending?labels.saving:labels.save}</button>
    </form>
  </details>;
}
export function SubmittedCatalogForms({workId}:{workId:string}) {
  const locale=usePortalLocale(), spanish=locale==='es-US', labels=copy[locale];
  const saved=useRemote<{items:{id:string;catalogSnapshot:{name:string;nameEsUS?:string;revision:number;form:CatalogForm;answers:Record<string,string|number|boolean>;quote?:{id?:string;sha256?:string;size?:number;attached?:true}}}[]}>(`/work/${workId}/catalog-requests`,5000);
  if(saved.error)return <ErrorNotice error={saved.error} retry={saved.refresh}/>;
  if(!saved.data?.items.length)return null;
  return <section role="region" lang={locale} aria-label={labels.submitted}><h2>{labels.submitted}</h2>{saved.data.items.map(({id,catalogSnapshot:s})=><article className="connection-record" key={id}><h3 lang={spanish && s.nameEsUS ? 'es-US' : 'en-US'}>{(spanish && s.nameEsUS) || s.name}</h3><Facts entries={[[labels.revision,s.revision],[labels.submittedCost,s.form.costCents===null?labels.unknown:new Intl.NumberFormat(locale,{style:'currency',currency:'USD'}).format(s.form.costCents/100)],[labels.delivery,s.form.deliveryHours===null?labels.unknown:`${s.form.deliveryHours} ${spanish?'horas corridas':'elapsed hours'}`],...s.form.fields.filter(f=>s.answers[f.id]!==undefined).map((f): [string, unknown] => {
        const answer = s.answers[f.id];
        const display = spanish && typeof answer === 'boolean' ? (answer ? labels.yes : labels.no) : optionLabel(f,String(answer),spanish);
        return [(spanish && f.labelEsUS) || f.label, display];
      })]}/>
      {s.quote&&<p>{labels.quoteTitle}: {s.quote.id?<a href={`/api/v1/catalog-quotes/${s.quote.id}`}>{labels.download} ({Math.ceil((s.quote.size??0)/1024)} KiB)</a>:labels.attached}</p>}<p>{labels.estimate}</p></article>)}</section>;
}
