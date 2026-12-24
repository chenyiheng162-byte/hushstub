// Drives the "Official pool" tab of the built page in headless Chrome: against the real public BNB Chain RPCs, then with
// them blocked, then with RPCs that never answer. Reads only. Run `npm run build` first. OUT=dir saves screenshots.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium, type Route } from "playwright-core";
import { MAINNET_RPCS } from "../web/src/official/chain.ts";
import { OFFICIAL } from "../web/src/official/checks.ts";

const dist = new URL("../web/dist", import.meta.url).pathname;
const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", json: "application/json", html: "text/html" };
const site = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname.replace(/\/$/, "/index.html");
  try {
    const body = readFileSync(dist + path);
    res.writeHead(200, { "content-type": TYPES[path.split(".").pop()!] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--mute-audio", "--disable-gpu"] });
try {
  for (const [mode, width, want] of [["live", 1280, "pass"], ["live", 390, "pass"], ["rpc-blocked", 390, "partial"], ["rpc-hangs", 390, "partial"]] as const) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    const held: Route[] = [], sent = new Set<string>();
    for (const rpc of MAINNET_RPCS) await ctx.route((u) => u.href.startsWith(rpc), (r) => {
      for (const call of [r.request().postDataJSON()].flat()) sent.add(call.method);
      return mode === "rpc-blocked" ? r.abort() : mode === "rpc-hangs" ? void held.push(r) : r.continue();
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector("body[data-ready]");
    await page.click('nav button[data-tab="official"]');
    assert.equal(await page.isVisible("#banner"), false, "the testnet banner contradicts this tab");
    const t0 = Date.now();
    await page.click("#of-read");
    await page.waitForSelector("#official[data-done]", { timeout: 120_000 });
    console.log(`${mode} ${width}px: ${await page.getAttribute("#official", "data-done")} in ${((Date.now() - t0) / 1000).toFixed(1)}s; RPC methods: ${[...sent].join(", ")}`);
    console.log(await page.locator("#official").innerText());
    if (out) await page.screenshot({ path: `${out}/official-${mode}-${width}.png`, fullPage: true });
    assert.equal(await page.getAttribute("#official", "data-done"), want);
    assert.equal(await page.locator("#official .checks li.ok").count(), mode === "live" ? 12 : 3);
    assert.equal(await page.locator("#official .checks li.bad").count(), 0);
    assert.deepEqual([...sent].filter((m) => !/^eth_(chainId|blockNumber|call|getCode|getTransactionByHash|getTransactionReceipt|getBlockByNumber)$/.test(m)), [], "only reads");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow");
    if (mode === "live") {
      // A testnet ticket relabelled for the official pool: every offline check passes, the pool itself says no.
      const sample = JSON.parse(readFileSync(`${dist}/sample.json`, "utf8"));
      const mainnet = { chainId: OFFICIAL.chainId, poolVault: OFFICIAL.poolVault };
      await page.click('nav button[data-tab="door"]');
      await page.click("#door details summary");
      assert.ok(await page.isVisible("#banner"));
      await page.click("#d-check"); // the prefilled testnet ticket still gets in
      await page.waitForSelector("#d-verdict.ok, #d-verdict.bad", { timeout: 60_000 });
      assert.equal(await page.textContent("#d-verdict"), "ADMIT");
      // Only the chain relabelled: our testnet pool does hold this payment, so the door must notice the chain.
      await page.fill("#d-list", JSON.stringify({ ...sample.door, chainId: OFFICIAL.chainId }));
      await page.fill("#d-ticket", JSON.stringify({ ...sample.tickets.genuine, chainId: OFFICIAL.chainId }));
      await page.click("#d-check");
      await page.waitForSelector("#d-verdict.ok, #d-verdict.bad", { timeout: 60_000 });
      assert.equal(await page.textContent("#d-verdict"), "REJECT");
      assert.match((await page.textContent("#d-checks"))!, /wrong chain/);
      await page.fill("#d-list", JSON.stringify({ ...sample.door, ...mainnet }));
      assert.match((await page.textContent("#d-event"))!, /real money on the official pool/);
      await page.fill("#d-ticket", JSON.stringify({ ...sample.tickets.genuine, ...mainnet }));
      await page.click("#d-check");
      await page.waitForSelector("#d-verdict.ok, #d-verdict.bad", { timeout: 60_000 });
      const last = await page.locator("#d-checks li").last().textContent();
      console.log(`  door on the official pool: ${await page.textContent("#d-verdict")}, ${last}`);
      assert.match(last!, /No such payment in the pool/);
    }
    assert.deepEqual(errors, []);
    await Promise.all(held.map((r) => r.abort().catch(() => {}))); // or closing the browser waits for them
    await ctx.close();
  }
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
process.exit(0);
