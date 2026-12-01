import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { action, apiFor, local, signIn } from "./connected-helpers.mjs";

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
