import { useEffect } from 'react';
import { useRemote } from './state';
import { Empty, ErrorNotice, Hero, Loading } from './primitives';
import { shortRef, useQueueSelection } from './work-queue';
import type { SearchType } from '../features/work/search-sources';
const labels:Record<SearchType,string>={ticket:'Tickets',person:'People',asset:'Assets',ci:'Configuration items',change:'Changes',problem:'Problems',catalog:'Catalog items',article:'Articles'};
interface SearchResult {id:string;type:SearchType;title:string;summary:string;href:string|null;identityKind?:string}
export function SearchSpace({query,parameters}:{query:string;parameters:string}) {
  useQueueSelection();
  const params=new URLSearchParams(parameters), type=params.get('type')||'',offset=Number(params.get('offset')||0);
  const result=useRemote<{items:SearchResult[];counts:Record<SearchType,number>;total:number;pageSize:number}>(`/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(type)}&offset=${offset}`);
  // The top bar navigates by hash. Enter on an unchanged, unfiltered query
  // needs a fresh read just like the Search button below.
  useEffect(() => {
    const bar = document.querySelector<HTMLFormElement>('form.top-search');
    if (!bar || type || offset) return;
    const repeat = () => {
      if (String(new FormData(bar).get('q') ?? '').trim() === query) result.refresh();
    };
    bar.addEventListener('submit', repeat);
    return () => bar.removeEventListener('submit', repeat);
  }, [query, type, offset, result.refresh]);
  function link(next:number) {return `#/search?q=${encodeURIComponent(query)}${type?'&type='+encodeURIComponent(type):''}&offset=${next}`;}
  return <>
    <Hero title="Workspace search"><p className="lead">Search all records you can read, including requests outside your current queue. Choose Tickets to compare request IDs.</p></Hero>
    <form key={parameters} className="knowledge-search" role="search" aria-label="Workspace search" onSubmit={event=>{
      event.preventDefault();
      const values=new FormData(event.currentTarget);
      const nextQuery=String(values.get('q')||'').trim(), nextType=String(values.get('type')||'');
      // Submitting the same search again doesn't fire a hash change.
      if (nextQuery===query && nextType===type && offset===0) result.refresh();
      else location.hash=`/search?q=${encodeURIComponent(nextQuery)}&type=${encodeURIComponent(nextType)}`;
    }}>
      <label>Search workspace<input name="q" type="search" defaultValue={query} maxLength={200}/></label>
      <label>Record type<select name="type" defaultValue={type}><option value="">All record types</option>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <button className="action secondary">Search</button>
    </form>
    {result.loading?<Loading/>:result.error?<ErrorNotice error={result.error} retry={result.refresh}/>:result.data&&<div style={{overflowWrap:'anywhere'}}>
      <p role="status">{result.data.total} visible {result.data.total===1?'result':'results'}{query?` for “${query}”`:''}.</p>
      {result.data.total>0&&<p>{Object.entries(labels).filter(([t])=>result.data!.counts[t as SearchType]>0).map(([t,label])=>`${label}: ${result.data!.counts[t as SearchType]}`).join(' · ')}</p>}
      {result.data.items.map(item=><article className="connection-record" key={`${item.type}:${item.identityKind||''}:${item.id}`} aria-label={`${item.title} search result`}>
        <p className="eyebrow">{labels[item.type]}{item.type==='ticket' && ` · ${shortRef(item.id)}`}</p>
        <h2>{item.href?<a href={item.href}>{item.title}</a>:item.title}</h2><p>{item.summary}</p>
      </article>)}
      {!result.data.items.length && (result.data.total
        ? <Empty title="This page is empty."><a href={link(0)}>Go to the first page of matches.</a></Empty>
        : <Empty title={query?'No visible records matched.':'Enter a name, serial or question.'}>Search matches recorded text and allows a single-character typo in words of at least four characters.</Empty>)}
      <nav aria-label="Search pages">{offset>0&&<a href={link(Math.max(0,offset-result.data.pageSize))}>Previous results</a>}{offset+result.data.pageSize<result.data.total&&<a href={link(offset+result.data.pageSize)}>Next results</a>}</nav>
    </div>}
  </>;
}
