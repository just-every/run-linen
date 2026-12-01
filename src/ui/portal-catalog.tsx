import { useRef,useState,type FormEvent } from 'react';
import { useRemote,useMutation,usePortalLocale } from './state';
import { ErrorNotice,Notice } from './primitives';
import { useQueue } from './queue';

interface Item {id:string;name:string;nameEsUS:string|null;departmentId:string|null;department_name:string|null}

const copy = {
  'en-US': {
    heading: 'Services across departments',
    intro: 'Choose a service, or ask above in your own words. Each team has its own catalog in this portal.',
    shared: 'Shared service desk',
    start: 'Start service request',
    workspace: 'Service workspace',
    need: 'What do you need?',
    next: 'Continue to service form',
    notice: 'This starts a request with this service team. Complete its form and any required quote on the next screen; no fulfillment has been approved or performed.',
  },
  'es-US': {
    heading: 'Servicios por departamento',
    intro: 'Elige un servicio o describe arriba lo que necesitas. Cada equipo tiene su propio catálogo en este portal.',
    shared: 'Mesa de servicio compartida',
    start: 'Iniciar solicitud de servicio',
    workspace: 'Equipo de servicio',
    need: '¿Qué necesitas?',
    next: 'Continuar al formulario de servicio',
    notice: 'Esto abre una solicitud con el equipo de servicio. Completa el formulario y adjunta la cotización si se requiere en la siguiente pantalla. El servicio sigue pendiente de aprobación y entrega.',
  },
};

/** Selection starts a new ticket in the item's workspace. It never moves an existing conversation. */
export function PortalCatalog() {
  const catalog=useRemote<{items:Item[]}>('/catalog'),mutation=useMutation(),key=useRef(crypto.randomUUID()),[selected,setSelected]=useState(''),queue=useQueue();
  const locale=usePortalLocale(), labels=copy[locale];
  if(catalog.error)return <ErrorNotice error={catalog.error} retry={catalog.refresh}/>;
  if(!catalog.data?.items.length)return null;
  const items=catalog.data.items, groups=[...new Set(items.map(c=>c.departmentId??''))],item=items.find(c=>c.id===selected);
  const displayName=(service:Item)=>locale==='es-US' ? service.nameEsUS??service.name : service.name;
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(!item)return;
    const result=await mutation.mutate<{id:string}>('/work',{title:item.name,body:new FormData(event.currentTarget).get('body'),kind:'service_request',departmentId:item.departmentId,deduplicationKey:key.current});
    if(result){key.current=crypto.randomUUID();queue.refresh();location.hash=`/work/${result.id}?catalogId=${encodeURIComponent(item.id)}`;}
  }
  return <section className="history" lang={locale} aria-label={labels.heading}><h2>{labels.heading}</h2><p>{labels.intro}</p>
    {groups.map(group=><article className="connection-record" key={group}><h3>{items.find(c=>c.departmentId===group)?.department_name??labels.shared}</h3><ul>{items.filter(c=>(c.departmentId??'')===group).map(c=><li key={c.id}><button className="text-button" lang={locale==='es-US'&&c.nameEsUS?'es-US':'en-US'} type="button" onClick={()=>{if(selected!==c.id)key.current=crypto.randomUUID();setSelected(c.id);}}>{displayName(c)}</button></li>)}</ul></article>)}
    {item&&<form className="inline-form" aria-label={labels.start} onSubmit={submit}><h3 lang={locale==='es-US'&&item.nameEsUS?'es-US':'en-US'}>{displayName(item)}</h3><p>{labels.workspace}: {item.department_name??labels.shared}</p>
      <label>{labels.need}<textarea name="body" required rows={3} maxLength={50000}/></label>
      <Notice>{labels.notice}</Notice>
      <ErrorNotice error={mutation.error}/><button className="action primary" disabled={mutation.pending}>{labels.next}</button>
    </form>}
  </section>;
}
