// The door page against a stand-in RPC that can be held, so a verdict arrives when the test says.
// No network. Run `npm run build` first; set CHROME to a Chrome or Chromium binary (default: Google Chrome on macOS).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { chromium, type Page } from "playwright-core";
import qrcode from "qrcode-generator";

const dist = new URL("../web/dist", import.meta.url).pathname;
const sample = JSON.parse(readFileSync(dist + "/sample.json", "utf8"));
let hold = false;
let down = false;
let failRpc = false;
const held: (() => void)[] = [];
const rpc = (res: ServerResponse, id: unknown, result: string) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
};
const site = createServer((req, res) => {
  const path = new URL(req.url!, "http://x").pathname;
  if (path === "/config" && !req.headers.referer?.includes("static")) {
    res.writeHead(200, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ chainId: 97, base: url.slice(0, -1), poolAddress: sample.door.poolVault }));
  }
  if (path === "/rpc") {
    let body = "";
    req.on("data", (d) => (body += d));
    return void req.on("end", () => {
      const { id } = JSON.parse(body);
      if (down) return void res.writeHead(503).end();
      if (failRpc) { res.writeHead(500); return void res.end("node down"); }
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
  page.on("dialog", (d) => void d.accept());
  await page.goto(url);
  await page.waitForSelector("body[data-ready]");
  await page.click('nav button[data-tab="door"]');
  await page.click("#door details:has(#d-list) summary");
  await page.fill("#d-list", JSON.stringify(sample.door));
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  return page;
}
const verdict = (page: Page) => page.textContent("#d-verdict");
const settled = (page: Page) => page.waitForSelector("#d-verdict.ok, #d-verdict.bad", { timeout: 20_000 });
const waiting = async (n: number) => { for (let i = 0; held.length < n; i++) { assert.ok(i < 400, "the page never asked the chain"); await new Promise((r) => setTimeout(r, 25)); } };
const reset = async (page: Page) => {
  await page.evaluate(() => { const d = document.querySelector("#d-reset")!.closest("details")!; if (!d.open) d.querySelector("summary")!.click(); });
  await page.click("#d-reset");
  await page.waitForTimeout(300); // let the admitted-seats delete land before the next check
};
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

  await reset(page);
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

  // A second ticket scanned (here: picked as a QR image) while the first is still being checked gets its own verdict.
  await reset(page);
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  hold = true;
  await page.click("#d-check");
  await waiting(1);
  const qr = qrcode(0, "M");
  qr.addData(JSON.stringify(sample.tickets.genuine));
  qr.make();
  await page.setInputFiles("#d-file", { name: "ticket.gif", mimeType: "image/gif", buffer: Buffer.from(qr.createDataURL(4, 16).split(",")[1], "base64") });
  await page.waitForFunction(() => document.getElementById("d-verdict")!.textContent === "Waiting");
  await release();
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "the scanned ticket is checked once the earlier lookup is done");
  console.log("ok: a scan during a check is not left Waiting");

  await reset(page);
  hold = true;
  await page.evaluate(() => { const b = document.querySelector<HTMLButtonElement>("#d-check")!; b.click(); b.click(); });
  assert.equal(await page.isDisabled("#d-check"), true, "Check is disabled while checking");
  assert.equal(await page.textContent("#d-check"), "Checking…");
  await waiting(1);
  await release();
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a double click must not turn a paid guest away");
  console.log("ok: a double click admits once");

  // The practice chain's "Invent a payment" pressed while the real ticket is still being checked.
  await reset(page);
  await page.evaluate((t) => {
    (document.getElementById("g-ticket") as HTMLTextAreaElement).value = t;
    (document.getElementById("g-door") as HTMLButtonElement).click(); // hidden outside the practice chain
  }, JSON.stringify(sample.tickets.genuine));
  hold = true;
  await page.click("#d-check");
  await waiting(1);
  await page.getByRole("button", { name: "Invent a payment" }).click();
  await page.waitForFunction(() => (document.getElementById("d-ticket") as HTMLTextAreaElement).value.includes('"0x1234"'));
  held.splice(0).forEach((f) => f()); // answer the first lookup only; the next one stays held
  await waiting(1);
  assert.equal(await verdict(page), "Checking…", "the real ticket's ADMIT must not appear beside the invented one");
  await release();
  await settled(page);
  console.log("ok: an invented payment pressed during a check gets its own check");

  await reset(page);
  const other = await door();
  hold = true;
  await page.click("#d-check");
  await other.click("#d-check");
  await waiting(2);
  await release();
  await Promise.all([settled(page), settled(other)]);
  assert.deepEqual([await verdict(page), await verdict(other)].sort(), ["ADMIT", "REJECT"], "two tabs of one browser share the used list");
  console.log("ok: two tabs checking at once admit the seat once");

  // The same door list with its pool address retyped in another letter case is still the same pool.
  await reset(page);
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT");
  const vault: string = sample.door.poolVault;
  const retyped = vault === vault.toLowerCase() ? "0x" + vault.slice(2).toUpperCase() : vault.toLowerCase();
  assert.notEqual(retyped, vault);
  await page.fill("#d-list", JSON.stringify({ ...sample.door, poolVault: retyped }));
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "REJECT", "a retyped pool address must not admit the seat again");
  await page.fill("#d-list", JSON.stringify(sample.door));
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  console.log("ok: the letter case of the pool address does not reopen a seat");

  await reset(page);
  down = true;
  await page.click("#d-check");
  await page.waitForFunction(() => document.getElementById("d-verdict")!.textContent === "NOT CHECKED", undefined, { timeout: 60_000 });
  down = false;
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a check that could not be made must not use up the seat");
  console.log("ok: an unreachable chain is not a REJECT");

  page.removeAllListeners("dialog"); // the two checks below answer their own dialogs
  await page.click('nav button[data-tab="guest"]');
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("refused")); });
  const asked = page.waitForEvent("dialog").then(async (d) => { const offered = d.defaultValue(); await d.dismiss(); return offered; });
  await page.evaluate(() => { (document.getElementById("g-ticket") as HTMLTextAreaElement).value = "a ticket"; });
  await page.click("#g-copy");
  assert.equal(await asked, "a ticket", "the text is offered for copying by hand");
  await page.waitForFunction(() => document.getElementById("g-copy")!.textContent === "Copy failed");
  console.log("ok: a refused copy is not called Copied");
  await page.waitForFunction(() => document.getElementById("g-copy")!.textContent === "Copy ticket", undefined, { timeout: 10_000 });
  await page.evaluate(() => { (document.getElementById("g-ticket") as HTMLTextAreaElement).value = ""; });
  await page.click("#g-copy");
  assert.match((await page.textContent("#g-status"))!, /No ticket to copy/);
  assert.equal(await page.textContent("#g-copy"), "Copy ticket", "an empty box is not Copied");
  console.log("ok: the copy word does not outlive the copy, and nothing is not copied");

  await page.click('nav button[data-tab="host"]');
  await page.evaluate(([door]) => localStorage.setItem(`hushstub:event-${door.poolVault}`, JSON.stringify({ door, invites: [], paid: {} })), [sample.door]);
  const replace = page.waitForEvent("dialog").then((d) => d.dismiss().then(() => d.type()));
  await page.click("#ev-create");
  assert.equal(await replace, "confirm", "an existing event is not replaced without asking");
  await page.waitForFunction(() => document.getElementById("ev-status")!.textContent === "Kept the current event.");
  assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).door, `hushstub:event-${sample.door.poolVault}`), sample.door);
  console.log("ok: a second Issue seats asks before replacing the event");
  // A node that does not answer is NOT CHECKED, never a red REJECT, and the seat stays unused.
  page.on("dialog", (d) => void d.accept());
  await page.click('nav button[data-tab="door"]');
  await reset(page);
  await page.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  failRpc = true;
  await page.click("#d-check");
  await page.waitForSelector("#d-verdict.unknown", { timeout: 20_000 });
  assert.equal(await verdict(page), "NOT CHECKED");
  const why = await page.textContent("#d-checks");
  assert.match(why!, /Could not ask the chain/);
  assert.doesNotMatch(why!, /HTTP request|Request body|viem/);
  assert.equal(await page.isDisabled("#d-check"), false, "Check is usable again after a failed lookup");
  failRpc = false;
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "ADMIT", "a check that could not run must not use up the seat");
  console.log("ok: an unanswered node is NOT CHECKED, without library jargon");

  // A door list with the wrong shape is refused in words.
  await page.fill("#d-list", "{}");
  await page.click('nav button[data-tab="host"]');
  await page.click('nav button[data-tab="door"]');
  assert.match((await page.textContent("#d-event"))!, /not a door list/);
  await page.click("#d-check");
  await settled(page);
  assert.equal(await verdict(page), "REJECT");
  assert.doesNotMatch((await page.textContent("#d-checks"))!, /Cannot read properties/);
  await page.fill("#d-list", JSON.stringify({ ...sample.door, event: "W".repeat(60) }));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "long event name at 375px");
  await page.fill("#d-list", JSON.stringify(sample.door));
  console.log("ok: a malformed door list gets a human reason");

  // No camera is not a rejected ticket.
  await page.click("#d-camera");
  await page.waitForFunction(() => document.querySelector("#d-checks")?.textContent?.includes("camera"), undefined, { timeout: 10_000 });
  assert.notEqual(await verdict(page), "REJECT");
  assert.equal(await page.getAttribute("#d-verdict", "class"), "verdict");
  console.log("ok: no camera leaves the verdict neutral");
  await page.close(); await other.close();

  // A verdict belongs to the door list it was checked against: replacing the event takes it off the screen.
  const staff = await ctx.newPage();
  staff.on("pageerror", (e) => errors.push(e.message));
  staff.on("dialog", (d) => void d.accept());
  await staff.goto(url);
  await staff.waitForSelector("body[data-ready]");
  const store = (list: unknown) => staff.evaluate(([k, v]) => localStorage.setItem(k, v),
    [`hushstub:event-${sample.door.poolVault}`, JSON.stringify({ door: list, invites: [], paid: {} })]);
  await store(sample.door);
  await staff.click('nav button[data-tab="door"]');
  await reset(staff);
  await staff.fill("#d-ticket", JSON.stringify(sample.tickets.genuine));
  await staff.click("#d-check");
  await settled(staff);
  assert.equal(await verdict(staff), "ADMIT");
  await staff.click('nav button[data-tab="host"]');
  await staff.click('nav button[data-tab="door"]');
  assert.equal(await verdict(staff), "ADMIT", "the verdict stays while the door list is the same");
  await store({ ...sample.door, event: "Another night" });
  await staff.click('nav button[data-tab="host"]');
  await staff.click('nav button[data-tab="door"]');
  assert.equal(await verdict(staff), "Waiting", "a verdict for the old door list must not stand under the new event");
  assert.equal(await staff.locator("#d-checks li").count(), 0);
  console.log("ok: a replaced event clears the old verdict");
  await staff.close();

  // The camera permission is answered after the visitor has left the Door tab: the camera must not stay on.
  const cam = await door();
  // A string, not a function: the TypeScript loader wraps nested functions in a helper the page does not have.
  await cam.evaluate(`
    window.__opened = 0;
    window.__stopped = 0;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise((ok) => {
      window.__opened++;
      window.__allow = () => ok({ getTracks: () => [{ stop: () => window.__stopped++ }] });
    }) } });
  `);
  await cam.click("#d-camera");
  await cam.click("#d-camera");
  assert.equal(await cam.evaluate(() => (window as any).__opened), 1, "a second click does not open a second stream");
  await cam.click('nav button[data-tab="host"]');
  await cam.evaluate(() => (window as any).__allow());
  await cam.waitForTimeout(100);
  assert.equal(await cam.evaluate(() => (window as any).__stopped), 1, "a camera allowed too late is switched off");
  await cam.close();
  console.log("ok: the camera does not stay on behind another tab");

  // Host and guest with a paid, partly cashed event and a shielded balance already in place.
  const pool = sample.door.poolVault;
  const invites = sample.door.seats.map((s: any) => ({ v: 1, event: sample.door.event, seat: s.seat, chainId: 97,
    poolVault: pool, request: { amount: sample.door.price, noteAddressHashes: [s.noteAddressHash],
      tokenId: sample.door.tokenId, expiresAt: String(Date.now() + 86_400_000) } }));
  const seeded = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seeded.addInitScript(([pool, door, invites, ticket]) => {
    const w = window as any;
    w.__asks = [] as string[];
    w.confirm = (m: string) => { w.__asks.push(m); return false; };
    localStorage.setItem(`hushstub:event-${pool}`, JSON.stringify({ door, invites, paid: { 1: 1, 2: 2 }, cashed: { 1: 1, 2: 1 } }));
    localStorage.setItem(`hushstub:balance-${pool}`, JSON.stringify({ commitment: "1", value: "50000000000000000" }));
    localStorage.setItem(`hushstub:bought-${pool}`, JSON.stringify({ [String(door.seats[2].noteAddressHash)]: ticket }));
    try { (navigator.clipboard as any).writeText = () => Promise.reject(new Error("denied")); } catch { /* copy check below will say */ }
    try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("denied")) } }); } catch { /* as above */ }
  }, [pool, sample.door, invites, sample.tickets.genuine] as const);
  const host = await seeded.newPage();
  host.on("pageerror", (e) => errors.push(e.message));
  await host.goto(url);
  await host.waitForSelector("body[data-ready]");
  const seatsText = await host.textContent("#ev-list");
  assert.match(seatsText!, /CASHED OUT/, "a withdrawn seat says so");
  assert.match(seatsText!, /PAID x2: 1 cashed out, 1 still in the pool/);
  await host.fill("#ev-seats", "");
  await host.click("#ev-create");
  assert.match((await host.textContent("#ev-status"))!, /whole number of seats/, "a blank seat count is an error, not a silent 1");
  await host.fill("#ev-seats", "2");
  await host.click("#ev-create");
  assert.match((await host.textContent("#ev-status"))!, /Kept/, "declining keeps the paid event");
  const asks = await host.evaluate(() => (window as any).__asks as string[]);
  assert.match(asks[0], /Replace the current event/);
  assert.match(asks[0], /Cash out first/);
  await host.click("#ev-backup");
  assert.match((await host.textContent("#ev-status"))!, /not downloaded/);
  assert.match((await host.evaluate(() => (window as any).__asks as string[])).at(-1)!, /private keys in plain text/);
  await host.click("#ev-door");
  await host.waitForFunction(() => document.querySelector("#ev-door")?.textContent?.includes("Copy failed"));
  console.log("ok: host overwrite, backup and copy failures are said out loud");

  await host.click('nav button[data-tab="guest"]');
  const code = Buffer.from(JSON.stringify(invites[2])).toString("base64");
  await host.fill("#g-invite", code);
  assert.notEqual(await host.inputValue("#g-ticket"), "", "the bought ticket shows for its invite");
  await host.fill("#g-invite", "hello junk");
  assert.equal(await host.inputValue("#g-ticket"), "", "junk invite clears the old ticket");
  assert.equal(await host.textContent("#g-qr"), "");
  assert.equal(await host.textContent("#g-status"), "");
  assert.doesNotMatch((await host.textContent("#g-topup"))!, /Top up [\d.]+ tBNB into/, "no amount for a junk invite");
  await host.fill("#g-invite", Buffer.from(JSON.stringify(invites[0])).toString("base64")); // not bought here, balance covers it
  assert.equal(await host.isDisabled("#g-topup"), true, "a second top-up cannot replace the balance");
  assert.match((await host.textContent("#g-topup"))!, /not needed/);
  console.log("ok: junk invites clear old results and a ready balance blocks top-up");

  // An earlier payment is being looked up: the invite it belongs to cannot be swapped under it.
  await host.evaluate(([pool, slot, ticket]) => localStorage.setItem(`hushstub:pending-${pool}-${slot}`, JSON.stringify({ ticket })),
    [pool, String(sample.door.seats[0].noteAddressHash), sample.tickets.genuine] as const);
  await host.fill("#g-invite", "");
  await host.fill("#g-invite", Buffer.from(JSON.stringify(invites[0])).toString("base64"));
  hold = true;
  await host.click("#g-pay");
  await waiting(1);
  assert.equal(await host.getAttribute("#g-invite", "readonly"), "", "the invite is fixed while a payment step runs");
  await release();
  await host.waitForFunction(() => document.querySelector("#g-status")?.textContent?.includes("did reach the pool"));
  assert.equal(await host.getAttribute("#g-invite", "readonly"), null);
  console.log("ok: the invite cannot change under a payment");

  // While one tab is in a money step, another tab of this browser starts none.
  const second = await seeded.newPage();
  second.on("pageerror", (e) => errors.push(e.message));
  await second.goto(url);
  await second.waitForSelector("body[data-ready]");
  await second.click('nav button[data-tab="guest"]');
  await host.evaluate(([pool, slot, ticket]) => {
    localStorage.removeItem(`hushstub:bought-${pool}`);
    localStorage.setItem(`hushstub:pending-${pool}-${slot}`, JSON.stringify({ ticket }));
  }, [pool, String(sample.door.seats[0].noteAddressHash), sample.tickets.genuine] as const);
  const code0 = Buffer.from(JSON.stringify(invites[0])).toString("base64");
  await host.fill("#g-invite", "");
  await host.fill("#g-invite", code0);
  await second.fill("#g-invite", code0);
  hold = true;
  await host.click("#g-pay");
  await waiting(1);
  for (const button of ["#g-pay", "#g-topup"]) {
    await second.evaluate((b) => { const el = document.querySelector<HTMLButtonElement>(b)!; el.disabled = false; el.click(); }, button);
    await second.waitForFunction(() => /Another tab|^Failed|already/.test(document.querySelector("#g-status")?.textContent ?? ""), undefined, { timeout: 30_000 });
    assert.match((await second.textContent("#g-status"))!, /Another tab of this browser/, button);
    await second.evaluate(() => { document.getElementById("g-status")!.textContent = ""; });
  }
  await release();
  await host.waitForFunction(() => document.querySelector("#g-status")?.textContent?.includes("did reach the pool"));
  await second.click("#g-pay");
  await second.waitForFunction(() => document.querySelector("#g-status")?.textContent?.includes("already paid"));
  await second.close();
  console.log("ok: two tabs do not run the guest's money steps at once");

  // The status and public view belong to the invite that was there.
  await host.evaluate(() => { document.getElementById("g-public")!.textContent = "about the last ticket"; });
  await host.fill("#g-invite", Buffer.from(JSON.stringify(invites[1])).toString("base64"));
  assert.equal(await host.textContent("#g-status"), "");
  assert.equal(await host.textContent("#g-public"), "");
  console.log("ok: another invite starts with a clean status");

  // Another tab pays this seat after this page enabled Pay: pressing it shows that ticket and sends nothing.
  await host.evaluate(([pool]) => localStorage.setItem(`hushstub:balance-${pool}`, JSON.stringify({ commitment: "1", value: "50000000000000000" })), [pool]);
  await host.fill("#g-invite", "");
  await host.fill("#g-invite", Buffer.from(JSON.stringify(invites[1])).toString("base64"));
  assert.equal(await host.isDisabled("#g-pay"), false);
  await host.evaluate(([pool, slot, ticket]) => {
    const key = `hushstub:bought-${pool}`;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), [slot]: ticket }));
  }, [pool, String(sample.door.seats[1].noteAddressHash), sample.tickets.genuine] as const);
  await host.click("#g-pay");
  await host.waitForFunction(() => /already paid|^Failed/.test(document.querySelector("#g-status")?.textContent ?? ""), undefined, { timeout: 30_000 });
  assert.match((await host.textContent("#g-status"))!, /already paid from this browser, so nothing was sent again/);
  assert.notEqual(await host.inputValue("#g-ticket"), "");
  console.log("ok: a seat paid in another tab is not paid twice");
  await seeded.close();

  // "Issue again" on a list drawn before another tab replaced the event must not write the old event back.
  const stale = await ctx.newPage();
  stale.on("pageerror", (e) => errors.push(e.message));
  await stale.goto(url);
  const expired = { ...sample.door, seats: sample.door.seats.map((s: any) => ({ ...s, expiresAt: "1" })) };
  const key = `hushstub:event-${pool}`;
  await stale.evaluate(([k, door, invites]) => localStorage.setItem(k as string, JSON.stringify({ door, invites, paid: {} })), [key, expired, invites] as const);
  await stale.reload();
  await stale.waitForSelector("body[data-ready]");
  const newer = { door: { ...sample.door, event: "Newer", seats: [{ seat: 1, noteAddressHash: "7" }] }, invites: [invites[0]], paid: {} };
  await stale.evaluate(([k, v]) => localStorage.setItem(k as string, JSON.stringify(v)), [key, newer] as const);
  await stale.click("#ev-list button");
  await stale.waitForFunction(() => /changed since|^Failed/.test(document.querySelector("#ev-status")?.textContent ?? ""), undefined, { timeout: 30_000 });
  assert.match((await stale.textContent("#ev-status"))!, /changed since/);
  assert.deepEqual(await stale.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key), newer);
  await stale.close();
  console.log("ok: a stale seat list cannot restore a replaced event");

  // The static page: grey buttons explained, chain reads and the practice chain fail in words
  // with a next step, when no public node answers.
  const stat = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const sp = await stat.newPage();
  sp.on("pageerror", (e) => errors.push(e.message));
  await sp.route(/publicnode|drpc|bnbchain\.org|bsc-dataseed/, (r) => void r.abort());
  await sp.goto(url + "?static");
  await sp.waitForSelector("body[data-ready]");
  await sp.click('nav button[data-tab="host"]');
  assert.equal(await sp.isVisible("#ev-static"), true, "grey host buttons are explained");
  await sp.click("#sc-read");
  await sp.waitForFunction(() => document.querySelector("#sc-out")?.textContent?.includes("no public BSC testnet node answered"), undefined, { timeout: 30_000 });
  assert.doesNotMatch((await sp.textContent("#sc-out"))!, /HTTP request|Request body|viem@/);
  await sp.evaluate(() => document.querySelector<HTMLButtonElement>("#host .tab-offer .primary")!.click());
  await sp.waitForFunction(() => document.querySelector("#tab-status-host")?.textContent?.includes("could not start"), undefined, { timeout: 30_000 });
  const nextSteps = await sp.evaluate(() => [...document.querySelectorAll("#tab-status-host button")].map((b) => b.textContent));
  assert.deepEqual(nextSteps, ["Watch the video", "Walk through the round instead"]);
  console.log("ok: static page failures are neutral and offer a next step");
  await stat.close();

  // A second read of the official pool that fails leaves none of the first read's results behind.
  const off = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const op = await off.newPage();
  op.on("pageerror", (e) => errors.push(e.message));
  await op.route((u) => !u.href.startsWith(url), (r) => void r.abort()); // the saved copy, no chain
  await op.goto(url + "?static");
  await op.waitForSelector("body[data-ready]");
  await op.click('nav button[data-tab="official"]');
  await op.click("#of-read");
  await op.waitForSelector("#official[data-done]", { timeout: 60_000 });
  assert.ok((await op.locator("#of-pool li, #of-payment li, #of-door li").count()) > 0);
  await op.route(/official\.json/, (r) => void r.abort());
  await op.click("#of-read");
  await op.waitForFunction(() => document.getElementById("of-status")!.textContent!.startsWith("Failed"), undefined, { timeout: 30_000 });
  assert.equal(await op.locator("#of-pool li, #of-payment li, #of-door li, #of-seen dd").count(), 0, "old checks stayed beside a failed read");
  assert.equal(await op.textContent("#of-badge"), "");
  console.log("ok: a failed re-read of the official pool shows no old results");
  await off.close();

  const bare = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const bp = await bare.newPage();
  bp.on("pageerror", (e) => errors.push(e.message));
  await bp.route(/sample\.json/, (r) => void r.fulfill({ status: 503, body: "unavailable" }));
  await bp.goto(url + "?static");
  await bp.waitForFunction(() => document.querySelector("#banner")?.textContent?.includes("could not load its recorded data"), undefined, { timeout: 10_000 });
  console.log("ok: missing recorded data is said, not left as the local-fork banner");
  await bare.close();

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  site.closeAllConnections();
  site.close();
}
