import { createApplication } from '../../src/application';
import type { Env } from '../../src/platform/types';
const app=createApplication();
const bodyReads=new Map<string,{started:boolean;released:boolean}>();
function bodyRead(id:string) {
  let signal=bodyReads.get(id);
  if(!signal){signal={started:false,released:false};bodyReads.set(id,signal);}
  return signal;
}
async function waitFor(check:()=>boolean) {
  const deadline=Date.now()+30_000;
  while(!check()){
    if(Date.now()>=deadline)throw new Error('Timed out waiting for the paused import request');
    await new Promise(resolve=>setTimeout(resolve,25));
  }
}
export default {fetch(request:Request,env:Env,execution:ExecutionContext) {
  // Pause the real request body at the authenticated route's first read.
  const control=new URL(request.url).pathname.match(/^\/__test\/body-read\/([^/]+)(\/release)?$/);
  if(control){
    const signal=bodyRead(control[1]);
    if(control[2]){signal.released=true;bodyReads.delete(control[1]);return new Response(null,{status:204});}
    return waitFor(()=>signal.started).then(()=>new Response(null,{status:204}));
  }
  const readId=request.headers.get('X-Test-Body-Read');
  if(readId&&request.body){
    const reader=request.body.getReader(), signal=bodyRead(readId);
    const body=new ReadableStream({
      async pull(controller){
        signal.started=true;
        await waitFor(()=>signal.released);
        const chunk=await reader.read();
        if(chunk.done)controller.close();else controller.enqueue(chunk.value);
      },
      cancel:reason=>reader.cancel(reason),
    },{highWaterMark:0});
    Object.defineProperty(request,'body',{value:body});
  }
  // A SQL read-only probe over the real D1 binding, never a fake application response.
  const db=env.DB,readOnly=request.headers.get('X-Test-Read-Only')==='1';
  env={...env,DB:{prepare(sql:string){if(readOnly&&!/^\s*SELECT\b/i.test(sql))throw new Error('DRY_RUN_ATTEMPTED_MUTATION');return db.prepare(sql);},async batch(statements:D1PreparedStatement[]){try{return await db.batch(statements);}catch(error){console.error('Fixture D1 batch failed',String(error));throw error;}}} as D1Database};
  return app.fetch(request,env,execution);
}};
