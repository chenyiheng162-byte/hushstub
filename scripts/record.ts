// Records a real, silent run of the app (headless Chrome against the local stack) with English captions.
// Frames are screenshots at 5 fps. While a proof is being built or a transaction is pending, one frame is
// taken every 2 s instead, so those waits are sped up 10x and the picture says so.
// With DEPLOYMENT + KEY_FILE the whole run is on public BSC testnet: the ticket it buys becomes the live sample of
// the static page (web/public/sample.json). REHEARSE=1 films the same code path against a local fork, into OUT.
// DEV=1 serves the UI from a Vite dev server instead of web/dist.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as serveHttp } from "node:http";
import { chromium, type Page } from "playwright-core";
import deployment from "../deployment.chain97.json" with { type: "json" };
import { rehearsal } from "../stack/rehearse.ts";
import { startStack } from "../stack/stack.ts";
import { RPCS } from "../web/src/live.ts";
import { poseidon } from "../web/src/pool.ts";
import { commitmentOf } from "../web/src/ticket.ts";

const out = process.env.OUT ? `${process.env.OUT.replace(/\/$/, "")}/` : new URL("../demo/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const port = Number(process.env.PORT ?? 8793);
if (process.env.REHEARSE && !process.env.OUT) throw new Error("REHEARSE needs OUT, so a rehearsal never replaces the demo files");
const rehearse = process.env.REHEARSE ? await rehearsal(port + 2000, console.log) : undefined;
const stack = await startStack(port, console.log, rehearse?.opts);
const testnet = stack.cfg.network === "testnet";
// Small amounts, so one filmed run on the public testnet costs about 0.001 tBNB.
const [price, topUp] = testnet ? ["0.0002", "0.0005"] : ["0.01", "0.05"];
const chapters: Record<string, number> = {};
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--mute-audio", "--disable-gpu"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
let vite: { close(): Promise<void> } | undefined;
if (process.env.DEV) {
  const { createServer } = await import("vite");
  const dev = await createServer({ root: "web", configFile: "web/vite.config.ts", server: { port: 5198, host: "127.0.0.1", hmr: false }, logLevel: "error" });
  await dev.listen();
  vite = dev;
  const api = /^\/(config|rpc|asp\/|faucet|approve|relay|ipfs\/)/;
  await ctx.route((u) => u.origin === stack.cfg.base && !api.test(u.pathname), async (route) => {
    const u = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:5198${u.pathname}${u.search}` }) });
  });
}
// In a rehearsal the "public" chain is the local fork.
if (rehearse) for (const url of RPCS) await ctx.route(`${url}/**`, async (route) =>
  route.fulfill({ response: await route.fetch({ url: stack.rpcUrl }), headers: { "access-control-allow-origin": "*", "content-type": "application/json" } }));
const page: Page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const t0 = Date.now();

// Any ffmpeg with libx264 works (FFMPEG=/path); the default is the npm-packaged macOS arm64 build.
const ffmpeg = process.env.FFMPEG ?? new URL("../node_modules/@ffmpeg-installer/darwin-arm64/ffmpeg", import.meta.url).pathname;
const enc = spawn(ffmpeg, ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", "5", "-i", "pipe:0",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", `${out}hushstub-demo.mp4`], { stdio: ["pipe", "ignore", "inherit"] });
let waiting = false, filming = true, frames = 0;
const film = async () => {
  while (filming) {
    const started = Date.now();
    try {
      const jpg = await page.screenshot({ type: "jpeg", quality: 80 });
      if (!enc.stdin.write(jpg)) await new Promise((r) => enc.stdin.once("drain", r));
      frames++;
    } catch { /* page busy or navigating */ }
    await new Promise((r) => setTimeout(r, Math.max(20, (waiting ? 2000 : 200) - (Date.now() - started))));
  }
};
/** Wait for a slow step with the sped-up badge on screen. */
async function slow<T>(job: () => Promise<T>): Promise<T> {
  await page.evaluate(() => {
    const b = document.body.appendChild(Object.assign(document.createElement("div"), { id: "fast", textContent: "waiting: sped up 10x" }));
    b.style.cssText = "position:fixed;right:14px;top:14px;background:#e5484d;color:#fff;font:700 16px system-ui;padding:6px 12px;border-radius:8px;z-index:100";
  });
  waiting = true;
  try { return await job(); } finally { waiting = false; await page.evaluate(() => document.getElementById("fast")?.remove()); }
}

const caption = async (text: string, hold = 3500) => {
  await page.evaluate((t) => {
    let c = document.getElementById("cap");
    if (!c) {
      c = document.body.appendChild(Object.assign(document.createElement("div"), { id: "cap" }));
      c.style.cssText = "position:fixed;left:50%;bottom:14px;transform:translateX(-50%);width:max-content;max-width:92%;background:#000e;color:#fff;font:600 19px/1.4 system-ui;padding:10px 18px;border-radius:10px;z-index:99;text-align:center;border:1px solid #f0b90b";
    }
    c.textContent = t;
  }, text);
  console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);
  await page.waitForTimeout(hold);
};
const until = (sel: string, text: string | RegExp) => page.locator(sel).filter({ hasText: text }).waitFor({ timeout: 600_000 });
const shot = (name: string) => page.screenshot({ path: `${out}${name}.png` });
const tab = (name: string) => page.click(`nav button[data-tab="${name}"]`);

// The built page with no backend at all, as it is published.
const dist = new URL("../web/dist", import.meta.url).pathname;
const site = serveHttp((req, res) => {
  const path = new URL(req.url!, "http://x").pathname;
  try {
    let body = readFileSync(dist + (path === "/" ? "/index.html" : path));
    // The published page is pinned to our public deployment; a rehearsal has its own.
    if (rehearse && path.endsWith(".js")) body = Buffer.from(body.toString().replaceAll(deployment.poolAddress, stack.cfg.poolAddress));
    res.writeHead(200, { "content-type": path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".json") ? "application/json" : path.endsWith(".mp4") ? "video/mp4" : "text/html" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise<void>((r) => site.listen(8795, "127.0.0.1", r));

let ok = false;
let filmed: Promise<void> | undefined;
try {
  await page.goto(stack.cfg.base);
  await page.waitForSelector("body[data-ready]", { timeout: 120_000 });
  filmed = film();
  await page.evaluate(() => {
    const d = document.body.appendChild(Object.assign(document.createElement("div"), { id: "hook" }));
    d.style.cssText = "position:fixed;inset:0;background:#0b0d10;color:#fff;z-index:98;display:flex;flex-direction:column;justify-content:center;gap:28px;padding:0 120px;font:600 30px/1.5 system-ui";
    for (const [color, text] of [["#e5484d", "Direct transfer: the organiser sees your wallet, and everyone can read who paid how much."],
      ["#46a758", "Hushstub: the payment transaction names no buyer, organiser or amount. Your receipt is your ticket."]]) {
      const p = d.appendChild(Object.assign(document.createElement("p"), { textContent: text }));
      p.style.cssText = `border-left:8px solid ${color};padding-left:20px;margin:0`;
    }
  });
  await caption(`Test demo on ${testnet ? "public BSC testnet" : "a local fork of BSC testnet"}: self-deployed Privacy Pools v2, mock ASP, no real money.`, 5500);
  await page.evaluate(() => document.getElementById("hook")!.remove());
  chapters.host = frames / 5;
  await page.fill("#ev-price", price);
  await caption("The host issues three seats. Each seat is a private v2 payment request.", 2500);
  await page.click("#ev-create");
  await until("#ev-status", "seats issued");
  await caption("Invites are sent one person at a time. The host needs no gas and no registration.", 4000);
  await page.click('#ev-list button[data-seat="2"]');
  const invite = await page.evaluate(() => document.body.dataset.invite!);
  chapters.guest = frames / 5;
  await tab("guest");
  await page.fill("#g-invite", invite);
  await caption("The guest opens the invite for seat 2, and tops up a shielded balance first.", 2500);
  await page.click("#g-topup");
  await slow(() => until("#g-status", /Shielded balance ready|Failed/));
  await caption(`Deposits are public (address and amount), so top up early. Now pay ${price} of ${topUp} privately.`, 4500);
  await page.click("#g-pay");
  await slow(() => until("#g-status", /Paid privately|Failed/));
  await caption("A zero-knowledge proof was built in the browser and a relayer submitted it. This receipt is the ticket.", 4500);
  await shot("ticket");
  const ticket = await page.inputValue("#g-ticket");
  await page.click("#g-chain");
  await until("#g-public", "sender");
  const payment = await page.evaluate(() => document.body.dataset.payment!);
  await page.locator("#g-public").scrollIntoViewIfNeeded();
  await caption("What the public sees: the relayer as sender. No guest, no host, no amount.", 5500);
  await shot("public-view");
  await tab("door");
  const fake = { ...JSON.parse(ticket), label: "12345" };
  const hash = await poseidon();
  fake.commitment = String(commitmentOf(hash, fake));
  await page.fill("#d-ticket", JSON.stringify(fake));
  await caption("At the door. First a careful forgery: edited, with every hash recomputed.", 2500);
  await page.click("#d-check");
  await until("#d-verdict", "REJECT");
  await until("#d-checks", "No such payment in the pool");
  await caption("Rejected by the chain: the Privacy Pool holds no such payment.", 4500);
  await shot("reject");
  // The door reads the guest's QR code from a picture of their screen.
  await tab("guest");
  const qrPicture = await page.locator("#g-qr").screenshot();
  await tab("door");
  await page.fill("#d-ticket", "");
  await page.setInputFiles("#d-file", { name: "ticket.png", mimeType: "image/png", buffer: qrPicture });
  await until("#d-verdict", "ADMIT");
  await caption("The real ticket, scanned from its QR image, passes six checks, read-only: no key, no wallet, no gas.", 4500);
  await shot("admit");
  await page.click("#d-check");
  await until("#d-verdict", "REJECT");
  await caption("Scan it again: that seat is already taken, even by a second payment of a forwarded invite.", 4000);
  await tab("host");
  await page.click("#ev-refresh");
  await slow(() => until("#ev-status", /seats paid|Failed/));
  await caption("The host's books reconcile by themselves: the v2 request tag finds the payment for seat 2.", 4500);
  await shot("host-paid");
  await page.click("#ev-cash");
  await slow(() => until("#ev-status", /Withdrew|Failed/));
  await caption("The host withdraws. That step is public, but it does not point to the guest.", 4500);
  await caption("Limits: tickets are bearer copies (first scan wins), and a demo pool gives no real anonymity.", 5000);
  const failedStep = (await page.locator(".status").allTextContents()).some((t) => t.startsWith("Failed"));
  // Public testnet: the published page reads the real payment from a public RPC while the camera runs.
  if (!process.env.DEV) {
    if (testnet) {
      await page.click("#ev-door");
      const door = JSON.parse(await page.evaluate(() => document.body.dataset.doorlist!));
      const real = JSON.parse(ticket);
      const sample = JSON.stringify({ note: "Test data: a door list and ticket from a run on public BSC testnet. Never publish a real event's door list.",
        payment, door, tickets: { genuine: real, "edited amount": { ...real, value: String(BigInt(real.value) + 1n) }, "rehashed fake": fake } }, null, 2);
      writeFileSync(`${dist}/sample.json`, sample);
      if (!rehearse) writeFileSync(new URL("../web/public/sample.json", import.meta.url), sample);
    }
    await page.goto("http://127.0.0.1:8795/");
    await page.waitForSelector("body[data-ready]");
    await tab("door");
    await page.evaluate(() => document.getElementById("sc-video")!.remove());
    await caption(testnet ? "The published page has no backend. It reads that same payment from a public RPC, live."
      : "The same flow also ran on public BSC testnet (chain 97). This reads that payment from the chain, live.", 2500);
    await page.click("#sc-read");
    await until("#sc-out", /commitments\(\)|Failed/);
    await caption("Public record: the relayer sends, value 0, no price in the calldata, two new commitments in the pool.", 7000);
    await shot("testnet");
    if ((await page.locator("#sc-out").textContent())!.startsWith("Failed")) throw new Error("testnet read failed");
    if (testnet) {
      await tab("door");
      await page.locator("#d-check").scrollIntoViewIfNeeded();
      await page.click("#d-check");
      await until("#d-verdict", "ADMIT");
      await page.locator("#d-checks").scrollIntoViewIfNeeded();
      await caption("Anyone can try the door there: the real ticket passes, checked against the public chain.", 5000);
    }
  }
  await caption("Hushstub. Built on the Privacy Pools v2 SDK. AI-assisted hackathon build.", 4000);
  ok = !failedStep;
} finally {
  await shot("last").catch(() => {});
  filming = false;
  await filmed;
  await new Promise((r) => { enc.on("close", r); enc.stdin.end(); });
  console.log(`video: ${frames} frames, ${(frames / 5).toFixed(0)}s`);
  if (ok) for (const to of [`${dist}/chapters.json`, ...(rehearse ? [] : [new URL("../web/public/chapters.json", import.meta.url)])])
    writeFileSync(to, JSON.stringify(chapters));
  // The static page still works.
  if (!process.env.DEV) {
    const p = await ctx.newPage();
    await p.goto("http://127.0.0.1:8795/");
    await p.waitForSelector("body[data-ready]");
    await p.click('nav button[data-tab="door"]');
    for (const [name, want] of [["genuine", "ADMIT"], ["rehashed fake", "REJECT"]]) {
      await p.click(`text=Sample: ${name}`);
      await p.click("#d-check");
      await p.locator("#d-verdict").filter({ hasText: want }).waitFor({ timeout: 30_000 });
      console.log(`static sample "${name}": ${want}${testnet ? " (live lookup)" : ""}`);
    }
    await p.screenshot({ path: `${out}static-sample.png` });
  }
  site.closeAllConnections();
  site.close();
  await ctx.close();
  await browser.close();
  await vite?.close();
  await stack.stop();
  rehearse?.stop();
  console.log(errors.length ? `browser errors:\n${errors.join("\n").slice(0, 3000)}` : "no browser errors");
  console.log(`record ${ok ? "ok" : "FAILED"}, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
process.exit(ok ? 0 : 1);
