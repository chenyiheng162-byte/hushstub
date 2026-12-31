// Exercise the host buttons offline. Another tab changes the saved door list during a pool operation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PoolSessionBuilder } from "@0xbow/privacy-pools-v2-sdk";

const pool = `0x${"11".repeat(20)}`;
const key = `hushstub:event-${pool}`;
const event = (hash: string) => JSON.stringify({
  door: { event: "Same name", price: "10", seats: [{ seat: 1, noteAddressHash: hash, expiresAt: "1" }] },
  invites: [{ seat: 1 }], paid: {},
});
const initial = event("7"), replacement = event("8");
const store = new Map([[key, initial]]);
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => store.set(k, v),
} });
globalThis.fetch = async (url) => {
  if (url === "/config") return Response.json({ chainId: 97, poolAddress: pool, base: "http://stack.test", deploymentBlock: 1 });
  assert.equal(url, "http://stack.test/faucet");
  return Response.json({});
};

let during = "";
let issued = 0;
const session = {
  discoverNotes: async () => { if (during.endsWith("scan")) store.set(key, replacement); },
  exportAccount: async () => ({ notes: during.startsWith("issue") ? [] : [{ noteAddressHash: "7", value: "10", commitment: "4" }] }),
  registerKeystore: async () => {},
  withdraw: async () => {
    if (during === "withdraw") store.set(key, replacement);
    return { status: during !== "reverted" }; // the SDK reports a revert this way instead of throwing
  },
  generatePaymentRequest: async () => {
    issued++;
    if (during === "issue") store.set(key, replacement);
    return { noteAddressHashes: ["9"], expiresAt: "100" };
  },
};
Object.assign(PoolSessionBuilder, { fromConfig: () => ({ withRpcInteractor: () => ({ create: async () => session }) }) });

class Element {
  dataset: Record<string, string> = {};
  value = "";
  readOnly = false;
  disabled = false;
  textContent = "";
  children: Element[] = [];
  onclick!: (e: { target: Element }) => Promise<void>;
  click() { return this.onclick({ target: this }); }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  querySelector(id: string) { return field(id); }
}
const elements = new Map<string, Element>();
function field(id: string): Element {
  if (!elements.has(id)) elements.set(id, new Element());
  return elements.get(id)!;
}
Object.assign(globalThis, { document: { body: field("body"), getElementById: field, createElement: () => new Element(), querySelectorAll: () => [] } });
await import("../web/src/main.ts");
await new Promise((resolve) => setImmediate(resolve));
assert.equal(field("body").dataset.ready, "1");

for (const [action, phase] of [["Check payments", "scan"], ["Cash out", "withdraw"], ["Issue again during scan", "issue-scan"], ["Issue again during issuance", "issue"]]) {
  test(`${action} cannot restore a replaced event`, async () => {
    store.set(key, initial);
    const issue = phase.startsWith("issue");
    issued = 0;
    if (issue) {
      during = "issue-setup";
      await field("ev-refresh").click(); // draw the expired seat for this event
    }
    during = phase;
    const button = issue ? field("ev-list").children[0].children[1] : field(phase === "scan" ? "ev-refresh" : "ev-cash");
    await button.click();
    assert.equal(store.get(key), replacement);
    assert.match(field("ev-status").textContent, /event changed/i);
    if (phase === "withdraw") assert.match(field("ev-status").textContent, /Withdrew/);
    assert.equal(issued, phase === "issue" ? 1 : 0);
  });
}

test("Check payments and Cash out still update an unchanged event", async () => {
  store.set(key, initial);
  during = "";
  await field("ev-refresh").click();
  assert.deepEqual(JSON.parse(store.get(key)!).paid, { 1: 1 });
  await field("ev-cash").click();
  assert.deepEqual(JSON.parse(store.get(key)!).cashed, { 1: 1 });
});

test("Cash out before any payment check does not leave the paid seat looking unpaid", async () => {
  store.set(key, initial);
  during = "";
  await field("ev-cash").click();
  const saved = JSON.parse(store.get(key)!);
  assert.deepEqual(saved.cashed, { 1: 1 });
  assert.deepEqual(saved.paid, { 1: 1 });
  assert.equal(field("ev-list").children[0].children[1].textContent, "CASHED OUT");
});

test("a reverted Cash out is not reported as withdrawn", async () => {
  store.set(key, initial);
  during = "reverted";
  field("ev-status").textContent = "";
  await field("ev-cash").click();
  assert.match(field("ev-status").textContent, /^Failed: .*reverted/);
  assert.equal(store.get(key), initial); // no seat is marked cashed out
});

test("an expired invite that turns out to be paid needs no new door list", async () => {
  store.set(key, initial);
  during = "issue-setup";
  await field("ev-refresh").click();
  during = "";
  issued = 0;
  await field("ev-list").children[0].children[1].click();
  assert.equal(issued, 0);
  assert.match(field("ev-status").textContent, /paid/i);
  assert.doesNotMatch(field("ev-status").textContent, /new door list/i);
});

test("a transaction lookup keeps the invite fixed until the read ends", async () => {
  field("g-ticket").value = "{}";
  const read = field("g-chain").click();
  assert.equal(field("g-invite").readOnly, true);
  assert.equal(field("g-copy").disabled, true);
  await read;
  assert.equal(field("g-invite").readOnly, false);
  assert.equal(field("g-copy").disabled, false);
});

test("opening a guest ticket with a damaged door list shows the correction hint", () => {
  field("d-list").value = "{}";
  field("g-ticket").value = JSON.stringify({ seat: 1, value: "10" });
  field("g-door").click();
  assert.match(field("d-event").textContent, /not a door list/);
  assert.equal(field("d-ticket").value, field("g-ticket").value);
  assert.equal(field("d-samples").children.length, 0);
});

test("copy feedback starts after permission and ignores an older completion", async () => {
  const button = field("g-copy");
  button.textContent = "Copy ticket";
  const pending: ((ok: boolean) => void)[] = [];
  const timers: (() => void)[] = [];
  Object.assign(globalThis, { window: {
    setTimeout: (fn: () => void) => timers.push(fn),
    prompt: () => assert.fail("an old copy must not prompt for an earlier ticket"),
  } });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: () => new Promise<void>((resolve, reject) => pending.push((ok) => ok ? resolve() : reject())),
  } });
  field("g-ticket").value = "one";
  button.click();
  field("g-ticket").value = "two";
  button.click();
  assert.equal(timers.length, 0);
  pending[1](true);
  await Promise.resolve();
  assert.equal(button.textContent, "Copied");
  pending[0](false);
  await Promise.resolve();
  assert.equal(button.textContent, "Copied");
  assert.equal(timers.length, 1);
  timers[0]();
  assert.equal(button.textContent, "Copy ticket");
});
