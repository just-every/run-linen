import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, open, cp, writeFile, readFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { startWorker } from "./worker-server.mjs";
const root = resolve(import.meta.dirname, "../.."),
  scratch = await mkdtemp(join(tmpdir(), "linen-ui-")),
  out = resolve(
    process.env.LINEN_TEST_OUTPUT ||
      join(root, ".wrangler", "ui-evidence", String(Date.now())),
  );
await mkdir(out, { recursive: true });
const logPath = join(out, "worker.log");
const log = await open(logPath, "a");
let worker;
async function command(bin, args) {
  await new Promise((yes, no) => {
    const child = spawn(bin, args, {
      cwd: root,
      stdio: ["ignore", log.fd, log.fd],
    });
    child.on("error", no);
    child.on("exit", (code) =>
      code === 0
        ? yes()
        : no(
            Error(
              `${bin} ${args.join(" ")} exited ${code}; inspect ${out}/worker.log`,
            ),
          ),
    );
  });
}
async function port() {
  const socket = createServer();
  await new Promise((r) => socket.listen(Number(process.env.LINEN_TEST_PORT || 0), "127.0.0.1", r));
  const value = socket.address().port;
  await new Promise((r) => socket.close(r));
  return value;
}
try {
  let url = process.env.LINEN_TEST_URL;
  if (!url) {
    if (!process.env.LINEN_TEST_BUILT) await command("pnpm", ["run", "build:app"]);
    await cp(join(root, "dist"), join(scratch, "dist"), { recursive: true });
    const value = await port();
    url = `http://127.0.0.1:${value}`;
    await writeFile(
      join(scratch, "dist/server/.dev.vars"),
      `AUTH_ORIGIN=${url}\nAPP_ORIGIN=${url}\nAUTH_LOCAL=true\nMAIL_PROVIDER=development\nSESSION_SECRET=${randomBytes(32).toString("hex")}\nENCRYPTION_KEY=${randomBytes(32).toString("base64")}\n`,
      { mode: 0o600 },
    );
    await command(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--persist-to",
      join(scratch, "state"),
      "--config",
      "wrangler.jsonc",
    ]);
    // Use the existing native Worker server: ProxyWorker can fail a POST on
    // a closing keep-alive connection before the application's role check.
    worker = await startWorker({
      config: join(scratch, "dist/server/wrangler.json"),
      port: value,
      persistTo: join(scratch, "state"),
      logPath,
    });
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(url + "/api/v1/setup");
        if (r.ok) {
          const data = await r.json();
          if (!data.required) throw Error("Isolated database is not empty");
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) throw Error("Isolated worker did not become ready");
  }
  const driver = process.argv[2] || "tests/ui/browser.mjs";
  if (driver === "tests/ui/asset-custody-journey.mjs") {
    if (!worker) throw Error("Asset tag acceptance needs the isolated Worker to seed a second workspace");
    if (process.platform === "linux" && homedir() !== userInfo().homedir) {
      process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(process.env.XDG_CACHE_HOME || join(userInfo().homedir, ".cache"), "ms-playwright");
    }
    const { assetTagBrowser } = await import("./asset-custody-journey.mjs");
    await assetTagBrowser(url, await worker.getD1Database("DB", "linen"));
  } else await new Promise((yes, no) => {
    const child = spawn(process.execPath, [driver, ...process.argv.slice(3)], {
      cwd: root,
      stdio: "inherit",
      // The browser driver uses the real account home even when RER runs in an isolated home.
      env: { ...process.env, HOME: userInfo().homedir, LINEN_TEST_URL: url, LINEN_TEST_OUTPUT: out, LINEN_TEST_STATE: worker ? join(scratch, "state") : "" },
    });
    child.on("error", no);
    child.on("exit", async (code) => {
      if (code === 0) return yes();
      // Include the server exception beside the failing assertion. Do not retry a write
      // or replace a transport failure with an application permission response.
      try {
        const output = await readFile(join(out, "worker.log"), "utf8");
        no(Error(`Browser acceptance exited ${code}; Worker output:\n${output.split("\n").slice(-80).join("\n")}`));
      } catch (error) { no(error); }
    });
  });
  console.log(`UI evidence: ${out}`);
} finally {
  if (worker) await worker.dispose();
  await log.close();
  await rm(join(scratch, "state"), { recursive: true, force: true });
  await rm(join(scratch, "dist"), { recursive: true, force: true });
}
