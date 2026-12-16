import assert from 'node:assert/strict';
import {apiFor} from './connected-helpers.mjs';

/** Native typed field editors and original histories share the existing authenticated product. */
export async function typedHistoryJourney({page,base,out}) {
 const api=apiFor(page),session=await api('/session');
 const work=await api('/work',{title:'Prepare the Denver meeting room',body:'Install the reviewed screen-sharing setup before Monday.',kind:'incident',deduplicationKey:'synthetic-linen-450'});
 const definitions=[['Office','dropdown',['Austin','Denver'],'Austin','Denver'],['Room capacity','number',[],8,12],['Accessible room','boolean',[],false,true],['Ready on','date',[],'2030-03-01','2030-03-02'],['Facilities checks','multiselect',['Power','Network'],['Power'],['Power','Network']]];
 for(const [name,type,options,before]of definitions){const field=await api('/desk-fields',{name,type,options,kinds:['incident'],requiredOn:[]});await api(`/mcp-fields/${field.id}/classification`,{nonpersonal:true});await api(`/work/${work.id}/fields`,{fieldId:field.id,value:before});}
 await page.goto(base+'/app#/work/'+work.id);await page.getByRole('heading',{level:2,name:work.title??'Prepare the Denver meeting room',exact:true}).waitFor();
 const classification=page.getByRole('region',{name:'Classification and priority'});await classification.getByRole('button',{name:'Override classification',exact:true}).click();const override=page.getByRole('form',{name:'Override classification'});await override.getByLabel('Ticket type',{exact:true}).selectOption('incident');await override.getByLabel('Category',{exact:true}).selectOption('hardware');await override.getByLabel('Subcategory',{exact:true}).selectOption('laptop');await override.getByLabel('Priority',{exact:true}).selectOption('P3');await override.getByLabel('Override reason',{exact:true}).fill('Meeting room screen setup needs a planned service visit.');let saved=page.waitForResponse(r=>r.url().endsWith(`/work/${work.id}/classification/override`)&&r.request().method()==='POST');await override.getByRole('button',{name:'Save classification override',exact:true}).click();assert.equal((await saved).status(),200);

 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000});
  for(const [name,type,,before,after]of definitions){const form=page.getByRole('form',{name:`Edit ${name}`,exact:true}),input=form.getByLabel(name,{exact:true});
   const current=type==='multiselect'?await input.evaluate(e=>[...e.selectedOptions].map(o=>o.value)):await input.inputValue();
   const desired=width===1440?after:before;
   if(['dropdown','boolean','multiselect'].includes(type))await input.selectOption(type==='multiselect'?desired:String(desired));else await input.fill(String(desired));
   const previousForm=await form.elementHandle();assert.ok(previousForm);
   const response=page.waitForResponse(r=>r.url().endsWith(`/work/${work.id}/fields`)&&r.request().method()==='POST');await form.getByRole('button',{name:`Save ${name}`,exact:true}).click();assert.equal((await response).status(),200);
   // A successful save refreshes the entire fields section. Finish that refresh
   // before editing another field, whose draft would otherwise be discarded.
   await previousForm.waitForElementState('hidden');await previousForm.dispose();await form.waitFor();
   assert.notDeepEqual(current,desired);assert.deepEqual((await api(`/work/${work.id}/desk`)).fields.find(f=>f.name===name).value,desired);
  }
  await page.getByRole('checkbox', { name: /Show internal activity/ }).check();
  const history=page.getByRole('list',{name:'Ticket activity',exact:true});await history.getByText(width===1440?'Office: Austin → Denver':'Office: Denver → Austin',{exact:true}).waitFor();await history.scrollIntoViewIfNeeded();
  await fitCapture(page,out,'ticket-typed-fields',width);
  const classified=classification.locator('details').filter({has:page.locator(':scope > summary').getByText('Classification history',{exact:true})});if(!await classified.evaluate(e=>e.open))await classified.locator(':scope > summary').click();await classified.getByRole('list',{name:'Classification history',exact:true}).getByText('Priority: none → P3',{exact:true}).waitFor();await classified.scrollIntoViewIfNeeded();await fitCapture(page,out,'classification-original-history',width);
 }
 const service=await api('/services',{name:'Denver meeting rooms',description:'Displays and room booking',businessImpact:'Meetings need a working room',source:'Facilities reviewed service register',observedAt:new Date().toISOString(),freshnessMs:86400000,visibility:'operators'});
 const incident=await api('/incidents',{title:'Denver meeting room display unavailable',serviceId:service.id,impact:'The room cannot host screen-sharing meetings',cohorts:['denver-room'],visibility:'operators'});
 const problem=await api('/problems',{title:'Meeting room display disconnects',serviceId:service.id,incidentIds:[incident.id],symptoms:'HDMI reconnect is needed after sleep',visibility:'operators'});
 await api(`/problems/${problem.id}/known-error`,{revision:problem.revision,cause:'Screen input remains asleep after a laptop wakes',evidenceIds:[incident.id]});
 const change=await api('/changes',{title:'Update the room display configuration',risk:'Review the display input before making a change',impact:'One meeting room may be unavailable',services:[service.id],window:{start:new Date(Date.now()+86400000).toISOString(),end:new Date(Date.now()+90000000).toISOString()},cohorts:['denver-room'],canaryCohorts:['denver-room'],implementation:{action:'deployment.canary',target:'meeting-room-display',beneficiaryId:session.principal.userId,payload:{configuration:'reviewed-input'}},compensation:{action:'deployment.compensate',target:'meeting-room-display',beneficiaryId:session.principal.userId,payload:{configuration:'prior-input'}},visibility:'operators'});
 const software=await api('/software-assets',{name:'Meeting room booking licence',serviceId:service.id,assetType:'saas',externalId:'ROOM-BOOKING-1042',source:'Facilities purchase register',currency:'USD',acquisitionCost:240,observedAt:new Date().toISOString(),visibility:'operators'});
 for(const [section,record,label]of [['services',service,'Service activity'],['problems',problem,'Problem activity'],['changes',change,'Change activity'],['software-assets',software,'Software asset activity']]){
  await page.goto(base+'/app#/'+section+'/'+record.id);const disclosure=page.locator('details').filter({has:page.locator(':scope > summary').getByText(label,{exact:true})}).first();await disclosure.locator(':scope > summary').click();const timeline=disclosure.getByRole('list',{name:label,exact:true});await timeline.locator(':scope > li').first().waitFor();
  for(const width of [1440]){await page.setViewportSize({width,height:1000});await timeline.scrollIntoViewIfNeeded();await fitCapture(page,out,section+'-original-history',width);}
 }
 const incidentId='55555555555555555555555555555555',auditId='66666666666666666666666666666666';
 const savedFile=(name,format,result)=>({name,format,base64:Buffer.from(JSON.stringify({result})).toString('base64')});
 const input={instance:'northstar-saved-export',files:[savedFile('incidents.json','incidents-json',[{sys_id:incidentId,number:'INC0010452',short_description:'Denver printer interrupted',description:'Reviewed source incident',caller_id:'77777777777777777777777777777777',state:'2',priority:'2',sys_created_on:'2025-03-12 08:30:00',sys_updated_on:'2025-03-12 09:30:00'}]),savedFile('sys-audit.json','audits-json',[{sys_id:auditId,tablename:'incident',documentkey:incidentId,fieldname:'priority',oldvalue:'3',newvalue:'2',user:'Maya Chen',sys_created_on:'2025-03-12 09:15:00'}])]};
 const reviewed=await api('/adoption/servicenow-imports/dry-run',{input}),job=await api('/adoption/servicenow-imports',{input,reviewedFingerprint:reviewed.fingerprint,operationKey:'synthetic-linen-452',acceptOmissions:true});for(let i=0;i<5;i++){const result=await api(`/adoption/servicenow-imports/${job.id}/resume`,{});if(result.state==='completed')break;assert.ok(i<4,JSON.stringify(result));}
 await page.goto(base+'/app#/work/'+reviewed.records[0].targets[0].id);
 await page.getByRole('checkbox', { name: /Show internal activity/ }).check();
 const imported=page.getByRole('list',{name:'Ticket activity',exact:true});await imported.getByText('Priority: P3 → P2',{exact:true}).waitFor();assert.ok((await imported.innerText()).includes('Maya Chen'));assert.ok((await imported.innerText()).includes('Original source attribution'));for(const width of [1440]){await page.setViewportSize({width,height:1000});await imported.scrollIntoViewIfNeeded();await fitCapture(page,out,'imported-servicenow-original-history',width);}
 const asset=await api('/assets',{serial:'NS-DENVER-A17',source:'Facilities purchase order PO-1042',location:'Denver stockroom'});
 const person=await api('/people',{source:'Facilities reviewed roster',sourceId:'synthetic-linen-451',name:'Jordan Lee',effectiveAt:new Date().toISOString(),observedAt:new Date().toISOString()});
 await api(`/assets/${asset.id}/commands`,{revision:1,command:'assign',personId:person.id,evidence:'IT desk custody receipt for the meeting room device'});
 await page.goto(base+'/app#/assets');const card=page.locator('.connection-record').filter({has:page.getByRole('heading',{name:'NS-DENVER-A17',exact:true})});await card.getByText('Serial-level custody history',{exact:true}).click();const timeline=card.getByRole('list',{name:'Asset activity',exact:true});await timeline.locator(':scope > li').first().waitFor();
 for(const width of [1440]){await page.setViewportSize({width,height:1000});await timeline.scrollIntoViewIfNeeded();await fitCapture(page,out,'hardware-original-history',width);}
 console.log('PASS native typed history at 1440: dropdown/multiselect/number/boolean/date saves and original ticket, service, problem, change, software and hardware activity');
}
async function fitCapture(page,out,name,width){await page.waitForFunction(()=>!document.querySelector('.loading'));await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${name} fits ${width}`);process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/DESK-017-${name}-${width}.png`,fullPage:true});process.env.LINEN_CAPTURE && await page.screenshot({path:`${out}/DESK-017-${name}-${width}-viewport.png`});}
