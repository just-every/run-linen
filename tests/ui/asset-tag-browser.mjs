import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { apiFor, finishFirstRun } from "./connected-helpers.mjs";

export async function assetTagBrowser(base, db) {
  const browser = await chromium.launch({
    ...(process.env.LINEN_CHROMIUM_EXECUTABLE ? { executablePath: process.env.LINEN_CHROMIUM_EXECUTABLE } : {}),
    headless: true,
    args: ["--no-sandbox", "--use-mock-keychain", "--password-store=basic"],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.addInitScript(() => {
      const camera = window.assetTagCamera = { frame: null, track: null, constraints: null };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async constraints => {
        camera.constraints = constraints;
        if (!camera.frame) throw new DOMException("Fixture denies camera access", "NotAllowedError");
        const canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = 540;
        const ctx = canvas.getContext("2d");
        const image = new Image();
        if (camera.frame !== "blank") {
          image.src = camera.frame;
          await image.decode();
        }
        const stream = canvas.captureStream(12);
        camera.track = stream.getVideoTracks()[0];
        const timer = setInterval(() => {
          if (stream.getVideoTracks()[0].readyState === "ended") return clearInterval(timer);
          ctx.fillStyle = "white";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (image.complete && image.naturalWidth)
            ctx.drawImage(image, (canvas.width - image.width) / 2, (canvas.height - image.height) / 2);
        }, 84);
        return stream;
      } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(String(error)));
    await page.goto(base + "/app");
    await page.getByLabel("Your name").fill("Asset scan owner");
    await page.getByLabel("Workspace name").fill("Asset scan workshop");
    await page.getByLabel("Work email").fill("asset-scan-owner@example.test");
    await page.getByLabel("Password", { exact: true }).fill("Synthetic-assets-browser-2026");
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("heading", { name: "Requests", exact: true }).waitFor();
    await finishFirstRun(page, base);
    const api = apiFor(page);
    await api("/assets", { serial: "DUPLICATE-1", assetTag: "LINEN-DUP-42", source: "Stock receipt 43" });
    await api("/assets", { serial: "DUPLICATE-2", assetTag: "LINEN-DUP-42", source: "Stock receipt 44" });
    await db.batch([
      db.prepare("INSERT INTO workspaces VALUES (?, ?, ?)").bind("asset-tag-foreign", "Other workshop", "2026-01-01"),
      db.prepare(`INSERT INTO work_assets (id,workspace_id,serial,state,source,observed_at,asset_tag)
        VALUES (?, ?, ?, 'stock', ?, ?, ?)`).bind("asset-tag-foreign-record", "asset-tag-foreign", "FOREIGN-LAPTOP-42", "Foreign receipt", "2026-01-01", "LINEN-FOREIGN-42"),
      // A matching tag outside the signed-in workspace must not make the local tag ambiguous.
      db.prepare(`INSERT INTO work_assets (id,workspace_id,serial,state,source,observed_at,asset_tag)
        VALUES (?, ?, ?, 'stock', ?, ?, ?)`).bind("asset-tag-shared-record", "asset-tag-foreign", "FOREIGN-SHARED-42", "Foreign receipt", "2026-01-01", "LINEN-LAPTOP+42"),
    ]);

    const devices = base + "/app#/assets";
    const form = page.getByRole("form", { name: "Find a device by asset tag" });
    const scanButton = form.getByRole("button", { name: "Scan with camera" });
    const waitForLookup = () => page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/assets/lookup");
    async function scan(fixture) {
      const image = await readFile(new URL(`./fixtures/asset-tags/${fixture}.png`, import.meta.url));
      await page.evaluate(frame => { window.assetTagCamera.frame = frame; }, `data:image/png;base64,${image.toString("base64")}`);
      const lookup = waitForLookup();
      await scanButton.click();
      const response = await lookup;
      await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "ended");
      return response;
    }
    async function openCustody(asset) {
      await page.waitForURL(devices + "/" + asset.id);
      await page.getByRole("heading", { name: "SCAN-LAPTOP-42", exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "DUPLICATE-1", exact: true }).count(), 0);
      const history = page.locator("details").filter({ has: page.getByText("Serial-level custody history", { exact: true }) });
      if (!await history.evaluate(details => details.open)) await history.locator(":scope > summary").click();
      await history.getByText("Stock receipt 42", { exact: true }).first().waitFor();
      await page.getByRole("link", { name: "All devices", exact: true }).click();
      await scanButton.waitFor();
    }

    await page.goto(devices);
    await scanButton.waitFor();
    await page.getByRole("heading", { name: "DUPLICATE-1", exact: true }).waitFor();
    // Another technician can record a device while the Devices list is already open.
    const asset = await api("/assets", { serial: "SCAN-LAPTOP-42", assetTag: "LINEN-LAPTOP+42", source: "Stock receipt 42" });
    assert.equal(await page.getByRole("heading", { name: "SCAN-LAPTOP-42", exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.assetTagCamera.constraints), null, "Camera starts only after a tap");
    assert.equal(await page.evaluate(() => innerWidth), 390);
    for (const fixture of ["laptop-code128", "laptop-qr"]) {
      const response = await scan(fixture);
      assert.equal(response.status(), 200);
      assert.deepEqual(await response.json(), { id: asset.id });
      assert.equal(await page.evaluate(() => window.assetTagCamera.constraints.video.facingMode.ideal), "environment");
      await openCustody(asset);
    }
    for (const fixture of ["duplicate-code128", "foreign-code128"]) {
      const response = await scan(fixture);
      assert.equal(response.status(), 404);
      assert.deepEqual(await response.json(), { error: { code: "not_found", message: "No unique device matches this asset tag." } });
      await form.getByRole("alert").getByText("No unique device matches this asset tag.").waitFor();
      assert.equal(page.url(), devices);
      assert.equal(await page.getByRole("heading", { name: "FOREIGN-LAPTOP-42", exact: true }).count(), 0);
    }

    await page.evaluate(() => { window.assetTagCamera.frame = "blank"; });
    await scanButton.click();
    await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "live");
    await form.getByRole("button", { name: "Stop camera" }).click();
    await page.waitForFunction(() => window.assetTagCamera.track?.readyState === "ended");
    await page.evaluate(() => { window.assetTagCamera.frame = null; });
    await scanButton.click();
    await form.getByText("Camera unavailable. Enter the asset tag to open the device.").waitFor();
    await form.getByLabel("Asset tag", { exact: true }).fill("LINEN-LAPTOP+42");
    const lookup = waitForLookup();
    await form.getByRole("button", { name: "Open device" }).click();
    assert.equal((await lookup).status(), 200);
    await openCustody(asset);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    console.log("PASS CHANNEL-005: Code 128 and QR camera frames open custody at 390 px, duplicate and foreign tags reveal no record, and manual entry works after denial");
  } finally {
    await browser.close();
  }
}
