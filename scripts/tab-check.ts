// The practice chain. First the whole round in Node, with real proofs checked by the real contract code. Then the built page in
// headless Chrome, as a visitor would use it: issue seats, pay, admit, cheat, cash out. Then with the public RPCs blocked.
// Needs the network and `npm run build`. OUT=dir saves screenshots.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { RPCS } from "../web/src/live.ts";
import { openTab, publicRpc } from "../web/src/tab/backend.ts";
import { cachedCircuit, quit, round } from "../test/tab-round.ts";

const T0 = Date.now(), say = (s: string) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
if (!process.env.PAGE_ONLY) {
  const tab = await openTab(JSON.parse(readFileSync(new URL("../web/public/tab.json", import.meta.url), "utf8")), publicRpc(RPCS), cachedCircuit);
  await round(tab, say);
  tab.close();
  await quit();
  say("node: whole round passed");
}

const dist = new URL("../web/dist", import.meta.url).pathname;
const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", json: "application/json", html: "text/html" };
const site = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname.replace(/\/$/, "/index.html");
  try { const body = readFileSync(dist + path); res.writeHead(200, { "content-type": TYPES[path.split(".").pop()!] ?? "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--mute-audio", "--disable-gpu"] });
try {
  for (const width of [390, 1280]) {
    const page = await (await browser.newContext({ viewport: { width, height: 812 } })).newPage();
    const errors: string[] = [], rpc = new Set<string>(), hosts = new Set<string>();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      hosts.add(new URL(r.url()).host);
      if (RPCS.some((u) => r.url().startsWith(u))) for (const c of [r.postDataJSON()].flat()) rpc.add(c.method);
    });
    let busyOnce = 0; // the download host has a bad moment: the page must carry on
    await page.route((u) => u.host === "media.githubusercontent.com", (r) => (busyOnce++ < 2 ? r.fulfill({ status: 503 }) : r.continue()));
    const shot = async (name: string) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: horizontal overflow at ${width}px`);
      if (out) await page.screenshot({ path: `${out}/tab-${name}-${width}.png` });
    };
    const status = (id: string, text: RegExp, timeout = 240_000) => page.locator(`#${id}`).filter({ hasText: text }).waitFor({ timeout });
    await page.goto(url);
    await page.waitForSelector("body[data-ready]");
    if (width === 390) {
      const box = (await page.getByText("Walk through the round").boundingBox())!;
      assert.ok(box.y + box.height <= 812, `the replay button left the first phone screen (y=${box.y})`);
    }
    await shot("start");
    const t = Date.now(), lap = (s: string) => say(`${width}px ${s} +${((Date.now() - t) / 1000).toFixed(1)}s`);
    await page.click("#try-tab");
    await page.waitForSelector("body[data-tab]", { timeout: 90_000 });
    lap("chain ready");
    await page.fill("#ev-seats", "2");
    await page.click("#ev-create");
    await status("ev-status", /2 seats issued/);
    await shot("host");
    await page.click('button[data-guest="1"]');
    await page.click("#g-topup");
    await status("g-status", /balance ready|Failed/);
    assert.match((await page.textContent("#g-status"))!, /balance ready/);
    lap("deposited");
    await page.click("#g-pay");
    await status("g-status", /Paid privately|Failed/);
    assert.match((await page.textContent("#g-status"))!, /Paid privately/);
    lap("paid");
    await page.click("#g-chain");
    await status("g-public", /Searched in/);
    const seen = (await page.textContent("#g-public"))!;
    assert.equal(seen.match(/not found/g)?.length, 5);
    assert.ok(!seen.includes("FOUND"));
    await shot("guest");
    await page.click("#g-door");
    const verdict = async (button: string, want: RegExp) => {
      await page.getByRole("button", { name: button, exact: true }).click();
      await page.locator("#d-checks").filter({ hasText: want }).waitFor({ timeout: 30_000 });
      return page.textContent("#d-verdict");
    };
    assert.equal(await verdict("Check ticket", /Seat not used yet/), "ADMIT");
    await shot("door");
    assert.equal(await verdict("Your ticket", /Already used/), "REJECT");
    assert.equal(await verdict("Edit the amount", /Amount or token/), "REJECT");
    assert.equal(await verdict("Move it to seat 2", /hash does not match/), "REJECT");
    assert.equal(await verdict("Invent a payment", /No such payment/), "REJECT");
    lap("door done");
    await page.click('nav button[data-tab="host"]');
    await page.click("#ev-refresh");
    await status("ev-status", /1 of 2 seats paid/);
    // The other seat, still unpaid: nothing of the first ticket may be left on the guest's screen.
    await page.click('button[data-guest="2"]');
    assert.deepEqual([await page.inputValue("#g-ticket"), await page.textContent("#g-status"), await page.locator("#g-qr svg").count(), await page.isVisible("#g-door")], ["", "", 0, false]);
    await page.click("#g-chain");
    await status("g-public", /Pay for a seat first/);
    await page.click('nav button[data-tab="host"]');
    await page.click("#ev-cash");
    await status("ev-status", /Withdrew|Failed/);
    assert.match((await page.textContent("#ev-status"))!, /Withdrew 0.01 tBNB/);
    lap("cashed out");
    await shot("cash");
    // It only reads from the public chain, and only from places we name in the README.
    assert.ok([...rpc].every((m) => ["eth_getCode", "eth_getStorageAt", "eth_getBalance", "eth_chainId"].includes(m)), [...rpc].join());
    say(`public RPC methods: ${[...rpc].join(", ")}; hosts: ${[...hosts].join(", ")}`);
    assert.deepEqual(errors, []);
    await page.reload();
    await page.waitForSelector("body[data-ready]");
    assert.equal(await page.evaluate(() => Object.keys(localStorage).length), 0, "the practice chain left something behind");
    await page.context().close();
  }
  const page = await (await browser.newContext()).newPage();
  for (const rpc of RPCS) await page.route((u) => u.href.startsWith(rpc), (r) => r.abort());
  await page.goto(url);
  await page.waitForSelector("body[data-ready]");
  await page.click("#try-tab");
  await page.locator("#tab-status-host").filter({ hasText: /Failed: No public BSC testnet RPC answered/ }).waitFor({ timeout: 60_000 });
  assert.equal(await page.isEnabled("#host .tab-offer .primary"), true, "the visitor can try again");
  say("RPCs blocked: says so, can be tried again");
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
