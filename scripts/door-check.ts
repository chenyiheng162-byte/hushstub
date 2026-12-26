// The door page against a stand-in RPC that can be held, so a verdict arrives when the test says.
// No network. Run `npm run build` first; set CHROME to a Chrome or Chromium binary (default: Google Chrome on macOS).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { chromium, type Page } from "playwright-core";

const dist = new URL("../web/dist", import.meta.url).pathname;
const sample = JSON.parse(readFileSync(dist + "/sample.json", "utf8"));
let hold = false;
let down = false;
const held: (() => void)[] = [];
const rpc = (res: ServerResponse, id: unknown, result: string) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
};
const site = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname;
  if (path === "/config") {
    res.writeHead(200, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ chainId: 97, base: url.slice(0, -1), poolAddress: sample.door.poolVault }));
  }
  if (path === "/rpc") {
    let body = "";
    req.on("data", (d) => (body += d));
    return void req.on("end", () => {
      const { id } = JSON.parse(body);
      if (down) return void res.writeHead(503).end();
      const answer = () => rpc(res, id, "0x" + "1".padStart(64, "0")); // every commitment is in the pool
      if (hold) held.push(answer); else answer();
    });
  }
  try {
    const file = readFileSync(dist + (path === "/" ? "/index.html" : path));
    res.writeHead(200, { "content-type": path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".json") ? "application/json" : "text/html" });
    res.end(file);
  } catch { res.writeHead(404); res.end(); }
});
let url = "";
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const ctx = await browser.newContext({ viewport: { width: 375, height: 800 } });
const errors: string[] = [];
async function door(): Promise<Page> {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector("body[data-ready]");
  await page.click('nav button[data-tab="door"]');
  await page.click("#door summary");
  await page.fill("#d-list", JSON.stringify(sample.door));
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  return page;
}
const verdict = (page: Page) => page.textContent("#d-verdict");
const settled = (page: Page) => page.waitForSelector("#d-verdict.ok, #d-verdict.bad", { timeout: 20_000 });
const waiting = async (n: number) => { for (let i = 0; held.length < n; i++) { assert.ok(i < 400, "the page never asked the chain"); await new Promise((r) => setTimeout(r, 25)); } };
const release = async () => { hold = false; held.splice(0).forEach((f) => f()); await new Promise((r) => setTimeout(r, 500)); };
try {
  const page = await door();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow at 375px");

  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT");
  await page.fill("#d-ticket", "somebody else's ticket");
  assert.equal(await verdict(page), "Waiting", "ADMIT must not stay beside a different ticket");
  console.log("ok: editing the ticket clears the verdict");

  await page.click("#d-reset");
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  hold = true;
  await page.click("#d-check");
  await waiting(1);
  await page.fill("#d-ticket", "somebody else's ticket");
  await release();
  assert.equal(await verdict(page), "Waiting", "a late answer must not be shown for a ticket that is gone");
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a dropped check must not use up the seat");
  console.log("ok: a late answer for a replaced ticket is dropped");

  await page.click("#d-reset");
  hold = true;
  await page.click("#d-check");
  await page.click("#d-check");
  await waiting(2);
  await release();
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a double click must not turn a paid guest away");
  console.log("ok: a double click admits once");

  await page.click("#d-reset");
  const other = await door();
  hold = true;
  await page.click("#d-check");
  await other.click("#d-check");
  await waiting(2);
  await release();
  await Promise.all([settled(page), settled(other)]);
  assert.deepEqual([await verdict(page), await verdict(other)].sort(), ["ADMIT", "REJECT"], "two tabs of one browser share the used list");
  console.log("ok: two tabs checking at once admit the seat once");

  await page.click("#d-reset");
  down = true;
  await page.click("#d-check");
  await page.waitForFunction(() => document.getElementById("d-verdict")!.textContent === "NOT CHECKED", undefined, { timeout: 60_000 });
  down = false;
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a check that could not be made must not use up the seat");
  console.log("ok: an unreachable chain is not a REJECT");

  await page.click('nav button[data-tab="guest"]');
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("refused")); });
  const asked = page.waitForEvent("dialog").then(async (d) => { const offered = d.defaultValue(); await d.dismiss(); return offered; });
  await page.evaluate(() => { (document.getElementById("g-ticket") as HTMLTextAreaElement).value = "a ticket"; });
  await page.click("#g-copy");
  assert.equal(await asked, "a ticket", "the text is offered for copying by hand");
  await page.waitForFunction(() => document.getElementById("g-copy")!.textContent === "Copy failed");
  console.log("ok: a refused copy is not called Copied");

  await page.click('nav button[data-tab="host"]');
  await page.evaluate(([door]) => localStorage.setItem(`hushstub:event-${door.poolVault}`, JSON.stringify({ door, invites: [], paid: {} })), [sample.door]);
  const replace = page.waitForEvent("dialog").then((d) => d.dismiss().then(() => d.type()));
  await page.click("#ev-create");
  assert.equal(await replace, "confirm", "an existing event is not replaced without asking");
  await page.waitForFunction(() => document.getElementById("ev-status")!.textContent === "Kept the current event.");
  assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).door, `hushstub:event-${sample.door.poolVault}`), sample.door);
  console.log("ok: a second Issue seats asks before replacing the event");

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
