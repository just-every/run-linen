import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { apiFor, finishFirstRun } from './connected-helpers.mjs';
import { connectedSetup } from './connected-setup.mjs';
import { connectedFrontier } from './connected-frontier.mjs';
import { connectedCancellation } from './connected-cancellation.mjs';
import { connectedLifecycle } from './connected-lifecycle.mjs';
import { connectedChanges, postImplementationReview } from './connected-change.mjs';
import { connectedRequest } from './connected-request.mjs';
import { responseJourney } from './response-journey.mjs';
import { knowledgeDraftJourney } from './knowledge-draft-journey.mjs';
import { collaborationJourney } from './sharing-journey.mjs';
const base=process.env.LINEN_TEST_URL,out=process.env.LINEN_TEST_OUTPUT;
await mkdir(out,{recursive:true});
const browser=await chromium.launch({ ...(process.env.LINEN_CHROMIUM_EXECUTABLE ? {executablePath:process.env.LINEN_CHROMIUM_EXECUTABLE} : {}), headless:true,args: ['--no-sandbox', "--use-mock-keychain","--password-store=basic"]});const context=await browser.newContext({timezoneId:'UTC',viewport:{width:1440,height:1000}});const page=await context.newPage();
const errors=[],checks=[];page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(15000);
const fixture=async data=>{const r=await fetch(base+'/__fixture/state',{method:'POST',headers:{Connection:'close'},body:JSON.stringify(data)});assert.ok(r.ok);return r.json()};
const tick = async () => {
  // The local Worker can close an idle socket while the browser checks the last tick.
  const response = await fetch(base + '/__fixture/tick', {
    method: 'POST',
    headers: { Connection: 'close' },
  });
  assert.ok(response.ok, await response.text());
};
const until=async(check,label)=>{for(let i=0;i<50;i++){await tick();if(await check())return;await new Promise(r=>setTimeout(r,300))}throw Error('Timed out: '+label)};
try{
 await page.goto(base + '/app');await page.getByLabel('Your name').fill('Fixture Owner');await page.getByLabel('Workspace name').fill('Native connected fixture');await page.getByLabel('Work email').fill('connected-owner@example.test');await page.getByLabel('Password',{exact:true}).fill('synthetic-Connected-browser-2026');await page.getByRole('button',{name:'Create workspace'}).click();await page.getByRole('heading',{name:'Requests', exact: true}).waitFor();
 await finishFirstRun(page,base);
 const api=apiFor(page),env={browser,context,page,api,base,out,fixture,tick,until};
 Object.assign(env,await connectedSetup(env));checks.push('J1 native connection validation, complete discovery, source review, mapping and unavailable provider recovery');
 Object.assign(env,await connectedRequest(env));checks.push('J2 native missing fact and denied request, reviewed standing authority, actual fixture grant and independently verified due removal; a member who already held another group keeps it, with no removal or duplicate addition, when a distinct temporary request expires');
 Object.assign(env,await connectedFrontier(env));checks.push('J6 native commitment, rival investigation, bounded source engineering, actual adoption, independent repair, matching reuse and rejected near-match/drift');
 await connectedCancellation(env);checks.push('J2 native cancellation of reversible and unknown effects: separate removal authority, provider reconciliation, no duplicate grant, independently verified denial');
 await connectedChanges(env);checks.push('J4 native controlled changes, conflicting windows, invalidated authority, distinct automatic cohort recovery, unknown effect, failed rollback, takeover, employee correction and actual delivery; J6 measured simplification with explicit total-work limits');
 await postImplementationReview(env);checks.push('CHANGE-010 operator watching-check selection and evidenced review closure after Uptime recovery and verified rollback');
 await connectedLifecycle(env);checks.push('J3 native leave independently verifies partial security, preserves retained rights and distinguishes cancelled unstarted duty from irreversible revoked sessions');
 for (const width of [1440, 390]) await responseJourney({...env,width});
 checks.push('DESK-008 canned response with requester name, cited full-history model summary and knowledge; public and private insertion, reload, explicit Send and requester isolation at 1440 and 390');
 await knowledgeDraftJourney(env);
 await collaborationJourney({...env,errors});
 checks.push('DESK-007 private mention and notified colleague, public-update watcher and vendor email/reply privacy at 1440; Slack remains CHANNEL-001 blocked');
 checks.push('KB-004 three resolved sources, reviewed publication and known-error rejection with scoped source links at 1440');
 await writeFile(out+'/persistence.json',JSON.stringify({commitmentId:env.commitmentId,workId:env.workId,grants:await api('/grants'),operations:await api('/operations'),fixture:await (await fetch(base+'/__fixture/evidence')).json()}));
 await env.issuerContext.close();
 assert.deepEqual(errors,[]);
 await writeFile(out+'/results.json',JSON.stringify({label:'Native emitted application; explicit external provider fixtures only',checks,pageErrors:errors},null,2));console.log(JSON.stringify({checks,pageErrors:errors}));
} catch(error) {
  const api = apiFor(page);
  const state = {
    operations: await api('/operations').catch(()=>null),
    changes: await api('/changes').catch(()=>null),
    simplifications: await api('/simplifications').catch(()=>null),
    provider: await fetch(base+'/__fixture/evidence',{
      headers:{Connection:'close'},signal:AbortSignal.timeout(2000),
    }).then(response=>response.json()).catch(()=>null),
  };
  await writeFile(out+'/failure-state.json',JSON.stringify(state,null,2)).catch(()=>{});
  if(process.env.LINEN_CAPTURE) await page.screenshot({path:out+'/failure.png',fullPage:true}).catch(()=>{});
  const body = await page.locator('body').innerText({timeout:2000}).catch(()=>'');
  await writeFile(out+'/failure.txt',String(error)+'\n'+body).catch(()=>{});
  throw error;
} finally { await browser.close(); }
