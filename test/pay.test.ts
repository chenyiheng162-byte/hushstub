// What the guest keeps when something fails after the payment has left. No network: the relayer, the RPC and
// the SDK session are stand-ins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { payInvite, topUp, type Deposit, type Invite, type Session, type StackConfig } from "../web/src/pool.ts";

const pool = `0x${"11".repeat(20)}` as const;
const cfg = { chainId: 97, base: "http://stack.test", relayer: `0x${"22".repeat(20)}`, poolAddress: pool } as unknown as StackConfig;
const invite: Invite = { v: 1, event: "e", seat: 1, chainId: 97, poolVault: pool, request: { noteAddressHashes: ["7"], amount: "0x1", tokenId: "0x0" } };

const guest = (discover: () => Promise<void>) => ({ fromBlock: "0x0", session: {
  prepareFulfillPaymentRequest: async () => ({ executeOptions: {
    recipientPendingNotes: [{ noteAddressHash: "7", value: "1", label: "2", commitment: "3" }],
    changePendingNotes: [{ commitment: "4", value: "5" }], transactTx: {},
  } }),
  discoverNotes: discover,
} }) as unknown as Session;

/** `inPool` is what PoolVault.commitments() answers; undefined means the RPC is down. */
function network(relay: "ok" | "error", inPool?: bigint) {
  globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
    const reply = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (String(url).endsWith("/relay")) return relay === "ok" ? reply(200, { hash: "0xaa" }) : reply(500, { error: "timed out waiting for the receipt" });
    if (inPool === undefined) return reply(400, { error: "down" });
    return reply(200, { jsonrpc: "2.0", id: JSON.parse(init!.body!).id, result: `0x${inPool.toString(16).padStart(64, "0")}` });
  }) as typeof fetch;
}
const pay = (session: Session, built: unknown[] = []) => payInvite(cfg, session, invite, "9", () => {}, (ticket) => built.push(ticket));
const fine = async () => {};

test("a payment that was relayed keeps its ticket when the balance cannot be re-read", async () => {
  network("ok");
  const res = await pay(guest(async () => { throw new Error("log scan failed"); }));
  assert.equal(res.hash, "0xaa");
  assert.equal(res.ticket.commitment, "3");
  assert.deepEqual(res.change, { commitment: "4", value: "5" });
});

test("a relay error after the payment landed still returns the ticket", async () => {
  network("error", 1n);
  const res = await pay(guest(fine));
  assert.equal(res.ticket.commitment, "3");
  assert.equal(res.hash, undefined);
});

test("a relay error with nothing in the pool, or no answer, fails but the ticket was already handed out to keep", async () => {
  for (const inPool of [0n, undefined]) {
    network("error", inPool);
    const built: unknown[] = [];
    await assert.rejects(pay(guest(fine), built), /timed out/);
    assert.equal(built.length, 1);
  }
});

/** A guest whose SDK records what was asked of it. `scan` is whether reading the balance works. */
function depositor(scan: boolean, sent: string[] = [], reverted = false) {
  return { address: "0x0", fromBlock: "0x0", session: {
    registerKeystore: async () => {},
    prepareDeposit: async () => ({ pendingNote: { commitment: "3", label: "2" } }),
    executeDeposit: async () => (sent.push("deposit"), { status: !reverted }),
    discoverNotes: async () => { if (!scan) throw new Error("log scan failed"); },
  } } as unknown as Session;
}

test("a top-up that fails after depositing is finished, not deposited again", async () => {
  network("ok", 1n);
  const sent: string[] = [], kept: Deposit[] = [];
  await assert.rejects(topUp(cfg, depositor(false, sent), 5n, () => {}, (d) => kept.push(d)), /log scan failed/);
  assert.deepEqual(kept, [{ commitment: "3", label: "2", value: "5" }]);
  assert.deepEqual(await topUp(cfg, depositor(true, sent), 5n, () => {}, undefined, kept[0]), kept[0]);
  assert.deepEqual(sent, ["deposit"]);
});

test("an earlier top-up the pool never got is deposited again; with no answer from the pool nothing is sent", async () => {
  const earlier: Deposit = { commitment: "3", label: "2", value: "5" };
  const sent: string[] = [];
  network("ok", 0n);
  await topUp(cfg, depositor(true, sent), 5n, () => {}, undefined, earlier);
  assert.deepEqual(sent, ["deposit"]);
  network("ok", undefined);
  await assert.rejects(topUp(cfg, depositor(true, sent), 5n, () => {}, undefined, earlier));
  assert.deepEqual(sent, ["deposit"]);
});

test("a reverted deposit is an error, not a shielded balance", async () => {
  network("ok", 0n);
  await assert.rejects(topUp(cfg, depositor(true, [], true), 5n, () => {}), /reverted/);
});
