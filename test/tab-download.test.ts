import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { download, openTab } from "../web/src/tab/backend.ts";
import { circuitCids } from "../web/src/circuits.ts";

// A first-time visitor on a flaky connection: the circuit download drops half way, or a host answers 503.
const snapshot = JSON.parse(readFileSync(new URL("../web/public/tab.json", import.meta.url), "utf8"));
const noRpc = async () => { throw new Error("no RPC in this test"); };
const body = (bytes: number, breakAfter?: number) => new Response(new ReadableStream({
  start(c) {
    c.enqueue(new Uint8Array(Math.min(bytes, breakAfter ?? bytes)).fill(7));
    if (breakAfter !== undefined) c.error(new TypeError("network error")); else c.close();
  },
}));

async function warm(circuit: (url: string) => Promise<Response>) {
  const tab = await openTab(snapshot, noRpc, circuit);
  try { const said: string[] = []; await tab.cfg.warm!(["deposit"], (s: string) => said.push(s)); return said; } finally { tab.close(); }
}

test("a download that drops half way is taken again from the next source", async () => {
  const calls: string[] = [];
  const said = await warm(async (url) => { calls.push(url); return calls.length === 1 ? body(1000, 400) : body(1000); });
  assert.ok(calls.length > 3, "the dropped file was asked for again");
  assert.ok(said.length > 0);
});

test("when every source drops, the visitor reads what happened, not 'network error'", async () => {
  await assert.rejects(() => warm(async () => body(1000, 400)), (e: Error) => /circuit download failed \(the connection dropped\); press the button again/.test(e.message));
});

test("a host that answers 503 is skipped", async () => {
  let n = 0;
  await warm(async () => (n++ % 2 === 0 ? new Response(null, { status: 503 }) : body(64)));
  assert.ok(n > 3);
});

test("circuits are known for the deposit step", () => assert.equal(circuitCids("deposit").length, 3));

test("a source that stops sending without closing is given up on", { timeout: 5000 }, async () => {
  const stuck = new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); } }));
  const counted: number[] = [];
  const got = await download(["a", "b"], async (url) => (url === "a" ? stuck : body(5)), (n) => counted.push(n), 50);
  assert.equal(got.length, 5);
  assert.equal(counted.reduce((a, b) => a + b, 0), 5);
  await assert.rejects(() => download(["a"], () => new Promise<Response>(() => {}), () => {}, 20), /the download stalled/);
});
