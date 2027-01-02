// Drives the built static page (no backend) in headless Chrome through the whole replay, against the real
// public RPCs, then again with the RPCs blocked, then with RPCs that accept a request and never answer. Run `npm run build` first. OUT=dir saves screenshots.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium, type Route } from "playwright-core";
import { RPCS } from "../web/src/live.ts";

const dist = new URL("../web/dist", import.meta.url).pathname;
const site = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname;
  try {
    const body = readFileSync(dist + (path === "/" ? "/index.html" : path));
    res.writeHead(200, { "content-type": path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".json") ? "application/json" : "text/html" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--mute-audio", "--disable-gpu"] });
try {
  for (const [mode, width, want] of [["live", 1280, "pass"], ["rpc-blocked", 390, "partial"], ["rpc-hangs", 390, "partial"]] as const) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    if (mode === "rpc-blocked") for (const rpc of RPCS) await ctx.route((u) => u.href.startsWith(rpc), (r) => r.abort());
    const held: Route[] = [];
    if (mode === "rpc-hangs") for (const rpc of RPCS) await ctx.route((u) => u.href.startsWith(rpc), (r) => void held.push(r));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector("body[data-ready]");
    const t0 = Date.now();
    await page.click("text=Walk through the round");
    if (mode === "live") {
      // Step by step, as a visitor would: each step's heading and its first check must be on screen when it is done.
      const steps = page.locator("#replay .replay > li");
      for (let i = 0; i < await steps.count(); i++) {
        if (i) await page.click("text=Next step");
        await steps.nth(i).and(page.locator("[data-result]")).waitFor({ timeout: 60_000 });
        await page.waitForTimeout(900); // smooth scroll
        const box = (await steps.nth(i).boundingBox())!;
        const bar = (await page.locator("#replay .controls").boundingBox())!;
        assert.ok(box.y >= bar.y + bar.height - 12 && box.y < 400, `step ${i + 1} is off screen at y=${box.y}`);
      }
    } else await page.click("text=Run all steps");
    await page.waitForSelector("#replay[data-done]", { timeout: 180_000 });
    console.log(`${mode}: ${await page.getAttribute("#replay", "data-done")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log((await page.locator("#replay .replay > li").allInnerTexts()).join("\n---\n"));
    const badges = await page.locator("#replay .badge:not(:empty)").allTextContents();
    console.log("badges:", [...new Set(badges)].join(", "));
    assert.equal(await page.getAttribute("#replay", "data-done"), want);
    for (const label of ["Next step", "Run all steps"]) assert.equal(await page.getByText(label).isVisible(), false, `${label} still shown at the end`);
    if (mode !== "live") assert.ok(Date.now() - t0 < 30_000, "a dead RPC must not keep the visitor waiting");
    for (const id of ["proof", "price", "rehash", "twice"]) {
      await page.evaluate(() => document.querySelector("#cheats .status")!.removeAttribute("data-verdict"));
      await page.click(`button[data-cheat="${id}"]`);
      const verdict = page.locator("#replay .status[data-verdict]");
      await verdict.waitFor({ timeout: 60_000 });
      console.log(`  cheat ${id}: ${await verdict.textContent()}`);
      // Offline, a cheat that needs the chain lookup must say "not checked" rather than "rejected".
      assert.equal(await verdict.getAttribute("data-verdict"), mode !== "live" && (id === "rehash" || id === "twice") ? "unchecked" : "rejected");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow");
    await page.click("#replay .features summary");
    if (out) await page.screenshot({ path: `${out}/replay-${mode}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await Promise.all(held.map((r) => r.abort().catch(() => {}))); // or closing the browser waits for them
    await ctx.close();
  }
  // A node that is up but slow with the door's lookup: the last cheat's answer must not stand while the next is judged.
  const slow = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const lookups: Route[] = [];
  for (const rpc of RPCS) await slow.route((u) => u.href.startsWith(rpc), (r) => {
    const { id, method } = r.request().postDataJSON() as { id: number; method: string };
    if (method === "eth_chainId") return r.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id, result: "0x61" }) });
    if (method === "eth_call") return void lookups.push(r);
    return r.abort();
  });
  const visit = await slow.newPage();
  await visit.goto(url);
  await visit.waitForSelector("body[data-ready]");
  await visit.click("text=Walk through the round");
  await visit.click("text=Run all steps");
  await visit.waitForSelector("#replay[data-done]", { timeout: 180_000 });
  await visit.click('button[data-cheat="proof"]');
  await visit.locator('#cheats .status[data-verdict="rejected"]').waitFor({ timeout: 60_000 });
  await visit.click('button[data-cheat="rehash"]');
  assert.equal(await visit.textContent("#cheats .status"), "Checking…");
  assert.equal(await visit.getAttribute("#cheats .status", "data-verdict"), null);
  console.log("slow lookup: the previous verdict is cleared while the next cheat runs");
  await Promise.all(lookups.map((r) => r.abort().catch(() => {})));
  await slow.close();
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
