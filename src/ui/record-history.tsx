import {useEffect} from 'react';
import {useRemote} from './state';
import {ErrorNotice,Loading} from './primitives';
import {ActivityTimeline} from './work-activity';
import type {ActivityEntry} from '../features/work/activity';
/** Server projection supplies original values after live record authority and erasure. */
export function RecordHistory({path,label,version,personName}:{path:string;label:string;version:string;personName?:(id:string)=>string}) {
 const remote=useRemote<{items:ActivityEntry[]}>(path,10000);
 useEffect(()=>remote.refresh(),[version]);
 const entries=(remote.data?.items??[]).map(entry=>personName ? {...entry,changes:entry.changes.map(change=> {
  if(change.field!=='commander')return change;
  const name=(id:unknown)=>typeof id==='string'&&id!=='Erased person'&&id!=='[erased]'?personName(id):id;
  return {...change,before:name(change.before),after:name(change.after)};
 })} : entry);
 return <details className="evidence"><summary>{label}</summary>
  {remote.loading?<Loading/>:remote.error?<ErrorNotice error={remote.error} retry={remote.refresh}/>:<ActivityTimeline entries={entries} label={label}/>}
 </details>;
}
