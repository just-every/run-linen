import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {agentPolicyFixture} from './agent-door-fixture.mjs'
import {mailEdge} from './mail-edge.mjs'

const require=createRequire(import.meta.resolve('wrangler/package.json'))
const {build}=require('esbuild')
const {Miniflare,convertV4MiniflareOptions}=require('miniflare')

export async function startBaseAuthServer({ownerEmail='owner@example.test'}={}) {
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
 const bindings={RER_BUSINESS_TRUST:policyFixture.trust,SESSION_SECRET:secret,SETUP_TOKEN:secret,ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),OWNER_EMAIL:ownerEmail,AUTH_ORIGIN:origin,APP_ORIGIN:'http://localhost:1',AUTH_LOCAL:'true',MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-provider-key',MAIL_FROM:'auth@localhost.test',RER_DEV_KEY:key}
 const compatibilityDate='2026-09-08',compatibilityFlags=['nodejs_compat']
 const databaseId='local-linen'
 const dir=await mkdtemp(join(tmpdir(),'linen-base-auth-'))
 let runtime
 async function close() {
  try { await runtime?.dispose() }
  finally { await rm(dir,{recursive:true,force:true}) }
 }
 try {
  const config=join(dir,'wrangler.json'),entry=join(dir,'worker.ts'),file=join(dir,'schema.sql')
  await writeFile(entry,`${mailEdge}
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
const development=withNativeDevIdentity(production);
export default {fetch(request, env, context) {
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
  runtime=new Miniflare(convertV4MiniflareOptions({
   port,host:'127.0.0.1',modules:true,script:built.outputFiles[0].text,compatibilityDate,compatibilityFlags,
   d1Databases:{DB:databaseId},r2Buckets:{ATTACHMENTS:'linen-base-auth-fixture'},
   bindings,resourcePersistencePath:join(dir,'v3'),isolatedResourcePersistencePath:join(dir,'isolated'),
  }))
  await runtime.ready
  const db=await runtime.getD1Database('DB')
  function request(path,{method='GET',body,cookie,headers={}}={}) {
   return fetch(origin+path,{method,redirect:'manual',headers:{Connection:'close',Origin:origin,...(body?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{}),...headers},...(body?{body:typeof body==='string'?body:JSON.stringify(body)}:{})})
  }
  return {origin,policyFixture,key,secret,db,request,close}
 } catch(error) {
  await close()
  throw error
 }
}
