import assert from 'node:assert/strict';
import { action, local, later, apiFor, signIn } from './connected-helpers.mjs';
import { captureJourney } from './viewport-evidence.mjs';
import { readFile } from 'node:fs/promises';

/** Full native screen journey; caller supplies the configured paid-edge fixture model. */
export async function knowledgeDraftJourney({page,api,base,out,model}) {
  const tickets=[];
  for(let i=0;i<3;i++) {
    const work=await api('/work',{title:'Knowledge journey network access',body:'The network session expired. A fresh network session restored access.',kind:'incident',context:{app:'Knowledge journey network'},deduplicationKey:crypto.randomUUID()});
    tickets.push(await api(`/work/${work.id}/commands`,{revision:work.revision,command:'close',resolutionCode:'Solved (workaround)',reason:'Employee reports usable network access after a fresh session'}));
  }
  const discovered=page.waitForResponse(r=>r.url().endsWith('/knowledge-drafts/detect')&&r.request().method()==='POST');
  await page.goto(base+'/app#/knowledge');
  assert.equal((await discovered).status(),200,'KB-004 opening Knowledge discovers candidates without model dispatch');
  let candidate=(await api('/knowledge-drafts')).items.find(d=>d.group.value==='knowledge journey network');
  assert.ok(candidate);assert.equal(candidate.sources.length,3);assert.equal(candidate.state,'candidate');
  const region=page.getByRole('region',{name:'Knowledge drafts'});
  await region.getByRole('heading',{name:candidate.title,exact:true}).waitFor();
  await captureJourney(page,{path:out+'/KB-004-candidate.png',fullPage:true});
  await action(page,'Generate '+candidate.title,{connectionId:model.id},'/knowledge-drafts/'+candidate.id+'/generate','Generate draft');
  let draft=await api('/knowledge-drafts/'+candidate.id);assert.equal(draft.state,'draft');assert.equal(draft.citations.length,3);
  await region.getByRole('heading',{name:draft.title,exact:true}).waitFor();
  const draftCard=region.getByRole('article',{name:draft.title+' knowledge draft'});
  await draftCard.getByText('Review source evidence',{exact:true}).click();
  assert.equal(await draftCard.getByRole('link').count(),3);
  await captureJourney(page,{path:out+'/KB-004-review.png',fullPage:true});
  draft=await action(page,'Review and publish '+draft.title,{scope:'employees',expiresAt:local(86400000),review:true},'/knowledge-drafts/'+draft.id+'/publish','Publish reviewed article');
  assert.equal(draft.state,'published');assert.ok(draft.reviewerId);
  const articles=(await api('/knowledge?q='+encodeURIComponent(draft.title))).items;
  assert.ok(articles.some(a=>a.id===draft.articleId));assert.equal(articles.find(a=>a.id===draft.articleId).sources.length,3);
  await page.goto(base+'/app#/knowledge?q='+encodeURIComponent(draft.title));
  await page.getByRole('heading',{name:draft.title,exact:true}).first().waitFor();
  await captureJourney(page,{path:out+'/KB-004-published.png',fullPage:true});
  // KB-003: the published answer is offered before a request is sent; confirming files nothing, sending anyway is never deflected.
  const reportPath=`/reports/work?from=${encodeURIComponent(new Date(Date.now()-60000).toISOString())}&to=2099-01-01T00:00:00.000Z&timezone=UTC`;
  const ask=async question=>{
    await page.goto(base+'/app#/work');
    await page.locator('#conversation-message').fill(question);
    const offered=page.waitForResponse(r=>r.url().endsWith('/knowledge/suggestions')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'Send message'}).click();
    assert.equal((await offered).status(),201);
    const panel=page.getByRole('region',{name:'Reviewed answers before you send'});
    await panel.getByRole('heading',{name:draft.title,exact:true}).waitFor();
    return panel;
  };
  const before=(await api('/work')).items.length;
  let panel=await ask('How do I recover network access?');
  await captureJourney(page,{path:out+'/KB-003-offered.png',fullPage:true});
  await panel.getByRole('button',{name:'This solved it'}).click();
  await page.getByText('Nothing was sent',{exact:false}).waitFor();
  assert.equal((await api('/work')).items.length,before,'KB-003 a confirmed answer files no request');
  assert.equal((await api(reportPath)).deflection.deflected,1);
  await page.setViewportSize({width:1440,height:900});
  panel=await ask('Recover network access did not work for me');
  await captureJourney(page,{path:out+'/KB-003-send-anyway-390.png',fullPage:true});
  await panel.getByRole('button',{name:'Send my request anyway'}).click();
  await page.waitForURL(/#\/work\/[^/?]+$/);
  const filed=await api('/work/'+page.url().split('#/work/')[1]);
  assert.ok(JSON.parse(filed.work.context_json).knowledgeSuggestionId,'KB-003 filing anyway keeps the offered suggestion on the request');
  const deflection=(await api(reportPath)).deflection;
  assert.equal(deflection.deflected,1,'KB-003 sending anyway is never counted as deflected');assert.equal(deflection.filedAfterSuggestion,1);
  await page.setViewportSize({width:1440,height:1000});
  const reader=await api('/members',{email:'knowledge-recipient@example.test',name:'Casey Recipient',password:'synthetic recipient browser password',roles:['employee']});
  const reply=await api('/work',{title:'Network guidance for Casey',body:'Casey needs help with a network session.',beneficiaryId:reader.id,deduplicationKey:crypto.randomUUID()});
  const callsBefore=(await (await fetch(base+'/__fixture/evidence')).json()).calls.filter(c=>c.kind==='model').length;
  await page.goto(base+'/app#/work/'+reply.id);
  const tools=page.getByLabel('Responses and summaries',{exact:true});
  await tools.locator(':scope > summary').click();
  await tools.getByLabel('Knowledge to cite',{exact:true}).selectOption(draft.articleId);
  const refused=page.waitForResponse(r=>r.url().endsWith(`/work/${reply.id}/response-assistance`)&&r.request().method()==='POST');
  await tools.getByRole('button',{name:'Draft shared reply',exact:true}).click();
  assert.equal((await refused).status(),404,'DESK-008 / KB-004 generated guidance cannot enter an unreadable beneficiary reply');
  await tools.getByRole('alert').waitFor();
  assert.equal((await api('/work/'+reply.id)).messages.length,1);
  assert.equal((await (await fetch(base+'/__fixture/evidence')).json()).calls.filter(c=>c.kind==='model').length,callsBefore);
  await captureJourney(page,{path:out+'/DESK-008-KB-004-recipient-refusal.png',fullPage:true});
  await api(`/work/${tickets[0].id}/commands`,{revision:tickets[0].revision,command:'reopen',reason:'The issue returned'});
  assert.ok(!(await api('/knowledge?q='+encodeURIComponent(draft.title))).items.some(a=>a.id===draft.articleId));
  const service=await api('/services',{name:'Knowledge journey known error',description:'Session support',businessImpact:'Sign in unavailable',source:'Reviewed browser evidence register',observedAt:later(0),visibility:'workspace'});
  const incident=await api('/incidents',{title:'Knowledge journey sign-in failure',serviceId:service.id,impact:'Sign-in unavailable',cohorts:['Denver'],visibility:'workspace'});
  let problem=await api('/problems',{title:'Knowledge journey reviewed known error',serviceId:service.id,incidentIds:[incident.id],symptoms:'A sign-in loop',visibility:'operators'});
  problem=await api(`/problems/${problem.id}/known-error`,{revision:problem.revision,cause:'A stale session claim repeats redirects',evidenceIds:['browser-session-observation']});
  await page.goto(base+'/app#/knowledge');
  await action(page,'Find knowledge candidates',{},'/knowledge-drafts/detect','Find candidates');
  candidate=(await api('/knowledge-drafts')).items.find(d=>d.group.type==='known-error'&&d.group.value===problem.id);assert.ok(candidate);
  await action(page,'Reject '+candidate.title,{reason:'This incident is still too specific for reusable guidance'},'/knowledge-drafts/'+candidate.id+'/reject','Keep rejection');
  await page.reload();await region.getByText('This incident is still too specific for reusable guidance',{exact:true}).waitFor();
  await captureJourney(page,{path:out+'/KB-004-known-error-rejected.png',fullPage:true});
  return {draftId:draft.id,articleId:draft.articleId,problemId:problem.id,rejectedId:candidate.id};
}

export async function knowledgeAttachmentJourney({ browser, page, api, base }) {
  const filename = "Linen's network guide (v2).pdf";
  const pdf = await readFile(new URL("./fixtures/knowledge-guide.pdf", import.meta.url));
  const title = "Network access guide";
  const body = "Reconnect to the company network using the reviewed guide.";
  const expiresAt = local(86400000);
  const password = "synthetic knowledge reader password";
  const email = "knowledge-file-reader@example.test";
  await api("/members", { name: "Knowledge reader", email, password, roles: ["employee"] });

  await page.goto(base + "/app#/knowledge");
  const { id, revision } = await action(page, "Publish reviewed knowledge", {
    title, body, scope: "employees", expiresAt, review: true,
  }, "/knowledge", "Save", 201);
  const card = view => view.getByRole("article").filter({ has: view.getByRole("heading", { name: title, exact: true }) });
  await card(page).getByText("Attach a file", { exact: true }).click();
  await card(page).getByLabel("Article file", { exact: false }).setInputFiles({ name: filename, mimeType: "application/pdf", buffer: pdf });
  const uploadPath = `/api/v1/knowledge/${id}/attachments`;
  const uploading = page.waitForResponse(r => r.url().endsWith(uploadPath) && r.request().method() === "POST");
  await card(page).getByRole("button", { name: "Upload attachment" }).click();
  const uploaded = await uploading;
  assert.equal(uploaded.status(), 201, await uploaded.text());
  const href = `${uploadPath}/${(await uploaded.json()).id}`;
  const ownerLink = card(page).getByRole("link", { name: filename, exact: true });
  await ownerLink.waitFor();
  assert.equal(await ownerLink.getAttribute("href"), href);

  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
  try {
    assert.equal((await context.request.get(base + href)).status(), 401, "Anonymous readers cannot use the direct URL");
    const reader = await context.newPage();
    await signIn(reader, base, email, password);
    await reader.goto(base + "/app#/knowledge?q=" + encodeURIComponent(title));
    const link = card(reader).getByRole("link", { name: filename, exact: true });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), href);
    assert.equal(await card(reader).getByText("Attach a file", { exact: true }).count(), 0);
    const readerSession = await apiFor(reader)("/session");
    const forbidden = await context.request.post(base + uploadPath, {
      headers: { Origin: base, "X-Linen-CSRF": readerSession.csrfToken },
      multipart: { file: { name: filename, mimeType: "application/pdf", buffer: pdf } },
    });
    assert.equal(forbidden.status(), 404, "Article readership does not permit upload");

    const downloading = reader.waitForEvent("download");
    await link.click();
    const download = await downloading;
    assert.equal(download.suggestedFilename(), filename);
    assert.deepEqual(await readFile(await download.path()), pdf, "The browser downloads the original PDF bytes");
    const direct = await context.request.get(base + href);
    assert.equal(direct.status(), 200);
    assert.equal(direct.headers()["cache-control"], "private, no-store");
    assert.match(direct.headers()["content-disposition"], /^attachment/);

    await api("/knowledge", { id, revision, title, body, expiresAt, review: true, scope: "operators" });
    assert.equal((await context.request.get(base + href)).status(), 404, "The same URL is denied after the audience changes");
    await reader.reload();
    await reader.getByRole("heading", { name: "No current answer matched." }).waitFor();
    assert.equal(await link.count(), 0);
    assert.equal((await apiFor(reader)("/session")).user.id, readerSession.user.id, "The reader is still signed in");
    const ownerRead = await page.request.get(base + href);
    assert.equal(ownerRead.status(), 200);
    assert.deepEqual(await ownerRead.body(), pdf, "The editor keeps access to the same file");
    console.log("PASS KB-005 native attachment upload, original PDF download and direct URL denial after audience change");
  } finally {
    await context.close();
  }
}
