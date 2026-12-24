// Drives the built static page (no backend) in headless Chrome through the whole replay, against the real
// public RPCs, then again with the RPCs blocked. Run `npm run build` first. OUT=dir saves screenshots.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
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
  for (const [mode, width, want] of [["live", 1280, "pass"], ["rpc-blocked", 390, "partial"]] as const) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    if (mode === "rpc-blocked") for (const rpc of RPCS) await ctx.route((u) => u.href.startsWith(rpc), (r) => r.abort());
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector("body[data-ready]");
    const t0 = Date.now();
    await page.click("text=Walk through the round");
    await page.click("text=Run all steps");
    await page.waitForSelector("#replay[data-done]", { timeout: 180_000 });
    console.log(`${mode}: ${await page.getAttribute("#replay", "data-done")} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log((await page.locator("#replay .replay > li").allInnerTexts()).join("\n---\n"));
    const badges = await page.locator("#replay .badge:not(:empty)").allTextContents();
    console.log("badges:", [...new Set(badges)].join(", "));
    assert.equal(await page.getAttribute("#replay", "data-done"), want);
    for (const id of ["proof", "price", "rehash", "twice"]) {
      await page.locator("#replay .status[data-verdict]").evaluate((e) => delete (e as HTMLElement).dataset.verdict).catch(() => {});
      await page.click(`button[data-cheat="${id}"]`);
      const verdict = page.locator("#replay .status[data-verdict]");
      await verdict.waitFor({ timeout: 60_000 });
      console.log(`  cheat ${id}: ${await verdict.textContent()}`);
      // Offline, a cheat that needs the chain lookup must say "not checked" rather than "rejected".
      assert.equal(await verdict.getAttribute("data-verdict"), mode === "rpc-blocked" && (id === "rehash" || id === "twice") ? "unchecked" : "rejected");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow");
    if (out) await page.screenshot({ path: `${out}/replay-${mode}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
