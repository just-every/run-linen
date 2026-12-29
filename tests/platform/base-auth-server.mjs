import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {agentPolicyFixture} from './agent-door-fixture.mjs'
import {mailEdge} from './mail-edge.mjs'

const require=createRequire(import.meta.resolve('wrangler/package.json'))
const {build}=require('esbuild')
const {Miniflare,convertV4MiniflareOptions}=require('miniflare')

export async function startBaseAuthServer({ firstRun, demo = false } = {}) {
 const socket=createServer()
 socket.listen(0,'127.0.0.1')
 await once(socket,'listening')
 const {port}=socket.address()
 socket.close()
 await once(socket,'close')

 const origin=`http://127.0.0.1:${port}`
 const policyFixture=await agentPolicyFixture(origin)
 const key='synthetic-dev-key-000000000000000000000000000000000000'
 const secret='synthetic-session-secret-0000000000000000000000000000'
 const bindings={...(demo?{RER_DEMO:'1'}:{}),RER_BUSINESS_TRUST:policyFixture.trust,SESSION_SECRET:secret,SETUP_TOKEN:secret,ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),OWNER_EMAIL:'owner@example.test',AUTH_ORIGIN:origin,APP_ORIGIN:'http://localhost:1',AUTH_LOCAL:'true',MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-provider-key',MAIL_FROM:'auth@localhost.test',RER_DEV_KEY:key}
 const compatibilityDate='2026-09-08',compatibilityFlags=['nodejs_compat']
 const databaseId='local-linen'
 const dir=await mkdtemp(join(tmpdir(),'linen-base-auth-'))
 let runtime
 async function close() {
  try { await runtime?.dispose() }
  finally { await rm(dir,{recursive:true,force:true}) }
 }
 try {
  const firstDeskImports=firstRun ? `
import {withFirstRun} from ${JSON.stringify(fileURLToPath(import.meta.resolve('@runeditrun/rer/modules/first-run')))};
import {applyFirstDesk} from ${JSON.stringify(resolve('src/features/first-desk/setup.ts'))};` : ''
  const config=join(dir,'wrangler.json'),entry=join(dir,'worker.ts'),file=join(dir,'schema.sql')
  await writeFile(entry,`${firstDeskImports}
${mailEdge}
import {baseAuthResponse} from ${JSON.stringify(resolve('src/platform/base-auth/http.ts'))};
import {createApplication} from ${JSON.stringify(resolve('src/application.ts'))};
import {originBindings} from ${JSON.stringify(resolve('src/platform/base-auth/service.ts'))};
import {withNativeDevIdentity} from ${JSON.stringify(resolve('src/platform/base-auth/dev.ts'))};
const app=createApplication();
const production={async fetch(request, env, context) {
 const fixture=mailFixture(request);
 if(fixture)return fixture;
 env=originBindings(env);
 return await baseAuthResponse(request,env)??app.fetch(request,env,context);
}};
const development=withNativeDevIdentity(${firstRun ? `withFirstRun(production, {content: ${JSON.stringify(firstRun)}, apply: applyFirstDesk})` : 'production'});
// Cloudflare ends a request that makes too many D1 calls. A batch is one call.
function limitedDatabase(db, limit) {
 const spend=()=>{if(--limit<0)throw new Error('Too many D1 calls in one request')};
 const wrap=native=>({native,bind:(...values)=>wrap(native.bind(...values)),...Object.fromEntries(['first','all','run','raw'].map(name=>[name,async(...args)=>{spend();return native[name](...args)}]))});
 return {prepare:sql=>wrap(db.prepare(sql)),async batch(statements){spend();return db.batch(statements.map(statement=>statement.native))}};
}
export default {fetch(request, env, context) {
 const limit=request.headers.get('x-test-d1-limit');
 if(limit)env={...env,DB:limitedDatabase(env.DB,Number(limit))};
 if(request.headers.get('x-test-mail-off')==='yes')return production.fetch(request,{...env,MAIL_PROVIDER:'none',MAIL_FROM:undefined,MAIL_API_KEY:undefined},context);
 if(request.headers.get('x-test-production')==='yes')return production.fetch(request,{...env,AUTH_LOCAL:'false'},context);
 return development.fetch(request,env,context);
}};`)
  await writeFile(config,JSON.stringify({name:'linen-base-auth-test',main:entry,compatibility_date:compatibilityDate,compatibility_flags:compatibilityFlags,d1_databases:[{binding:'DB',database_name:'linen',database_id:databaseId}]}))
  const migrations=(await readdir('migrations')).filter(name=>name.endsWith('.sql')).sort()
  await writeFile(file,(await Promise.all(migrations.map(name=>readFile(join('migrations',name),'utf8')))).join('\n'))
  const migrate=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','execute','DB','--config',config,'--local','--persist-to',dir,'--file',file],{encoding:'utf8'})
  assert.equal(migrate.status,0,migrate.stdout+migrate.stderr)

  const built=await build({entryPoints:[entry],bundle:true,format:'esm',platform:'browser',external:['node:*'],target:'es2022',write:false})
  // Serve HTTP from the test Worker's runtime. Wrangler dev's extra forwarding
  // socket can close between the erasure response and the next MCP POST.
  const options=convertV4MiniflareOptions({
   port,host:'127.0.0.1',modules:true,script:built.outputFiles[0].text,compatibilityDate,compatibilityFlags,
   d1Databases:{DB:databaseId},r2Buckets:{ATTACHMENTS:'linen-base-auth-fixture'},
   bindings,resourcePersistencePath:join(dir,'v3'),isolatedResourcePersistencePath:join(dir,'isolated'),
  })
  async function start() {
   runtime=new Miniflare(options)
   await runtime.ready
   return runtime.getD1Database('DB')
  }
  const db=await start()
  async function restart() {
   await runtime.dispose()
   return start()
  }
  function request(path,{method='GET',body,cookie,headers={}}={}) {
   return fetch(origin+path,{method,redirect:'manual',headers:{Connection:'close',Origin:origin,...(body?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{}),...headers},...(body?{body:typeof body==='string'?body:JSON.stringify(body)}:{})})
  }
  return {origin,policyFixture,key,secret,db,request,restart,close}
 } catch(error) {
  await close()
  throw error
 }
}
