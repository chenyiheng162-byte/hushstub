// The "Official pool" checks on a saved mainnet payment, with no network. Contract state is a stub and is tested as such.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { groth16 } from "snarkjs";
import { doorChecks, OFFICIAL, OFFICIAL_PAYMENT, paymentChecks, poolChecks, visible, type OfficialChain } from "../web/src/official/checks.ts";
import { decodeTransact, type Groth16Verify, type TxRecord } from "../web/src/replay/verify.ts";
import { chainOf } from "../web/src/live.ts";
import { poseidon } from "../web/src/pool.ts";
import { verifyTicket } from "../web/src/ticket.ts";
import type { Result } from "../web/src/replay/steps.ts";

const json = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const tx = json("../web/public/official.json").payment as TxRecord;
const ours = BigInt(json("../web/public/sample.json").tickets.genuine.commitment);
/** Testnet verifier bytecode. It holds the same keys as mainnet's; scripts/official-check.ts compares the real one. */
const code = json("./fixtures/verifier-code.json");
const t = decodeTransact(tx.input);
const verify: Groth16Verify = (k, s, p) => groth16.verify(k as never, s, p as never);
const chain: OfficialChain = {
  entrypointPool: async () => OFFICIAL.poolVault, poolKeystore: async () => OFFICIAL.keystore, poolAspRegistry: async () => OFFICIAL.aspRegistry,
  paused: async () => false, bnb: async () => ({ enabled: true, minAmount: 1n }),
  commitments: async (c) => (t.commitments.includes(c) ? BigInt(tx.timestamp) : 0n), spentNullifiers: async () => 1n, verifierCode: async (c) => code[c],
};
const all = async (c?: OfficialChain, record = tx) => (await Promise.all([poolChecks(c), paymentChecks(record, verify, c), doorChecks(record, ours, c)])).flat();
const failed = (results: Result[]) => results.filter((r) => r.status === "fail").length;
after(async () => { await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate(); });

test("every check passes on the recorded official payment", async () => {
  assert.equal(tx.hash, OFFICIAL_PAYMENT);
  const results = await all(chain);
  assert.equal(results.length, 12);
  assert.deepEqual(results.filter((r) => r.status !== "pass"), []);
});

test("without an RPC the proof is still checked and chain reads are never reported as passed", async () => {
  const dead = new Proxy({}, { get: () => async () => { throw new Error("down"); } }) as OfficialChain;
  for (const c of [undefined, dead]) {
    const results = await all(c);
    assert.equal(failed(results), 0);
    assert.equal(results.filter((r) => r.status === "skip").length, 9);
  }
});

test("a pool that is not the official one, is paused, or uses other circuits is caught", async () => {
  const other = `0x${"1".repeat(40)}`;
  for (const change of [{ entrypointPool: async () => other }, { poolKeystore: async () => other }, { poolAspRegistry: async () => other },
    { paused: async () => true }, { bnb: async () => ({ enabled: false, minAmount: 0n }) }, { verifierCode: async () => code.deposit }])
    assert.equal(failed(await poolChecks({ ...chain, ...change })), 1, Object.keys(change)[0]);
});

test("a changed payment is caught", async () => {
  for (const change of [{ status: "reverted" }, { to: OFFICIAL.entrypoint }]) assert.equal(failed(await paymentChecks({ ...tx, ...change }, verify, chain)), 1);
  // The last byte of the first proof point: calldata is the selector, three offsets, then pA.
  const at = 2 + 8 + 64 * 3 + 63;
  const input = `${tx.input.slice(0, at)}${tx.input[at] === "0" ? "1" : "0"}${tx.input.slice(at + 1)}` as TxRecord["input"];
  assert.ok(failed(await paymentChecks({ ...tx, input }, verify, chain)) >= 1);
  assert.equal(failed(await doorChecks(tx, ours, { ...chain, commitments: async () => 0n })), 1);
  assert.equal(failed(await doorChecks(tx, ours, { ...chain, commitments: async () => 1n })), 1);
});

test("the relayer's fee is the only amount a stranger reads", () => {
  assert.deepEqual(visible(tx).filter(([, v]) => /\d BNB/.test(v)), [["Left the pool", "0.000049500000021 BNB, to the relayer"]]);
});

test("each pool is tied to its own chain", () => {
  assert.equal(chainOf(OFFICIAL.poolVault), 56);
  assert.equal(chainOf(json("../web/public/sample.json").door.poolVault), 97);
  assert.throws(() => chainOf(OFFICIAL.entrypoint), /another pool/);
});

test("the door would admit an official-pool ticket once that pool holds its commitment (stubbed lookup)", async () => {
  const sample = json("../web/public/sample.json");
  const on = { chainId: OFFICIAL.chainId, poolVault: OFFICIAL.poolVault };
  const door = { ...sample.door, ...on }, ticket = { ...sample.tickets.genuine, ...on };
  const verdict = async (at: bigint) => (await verifyTicket(ticket, door, new Set(), await poseidon(), async (pool, c) => {
    assert.equal(pool, OFFICIAL.poolVault);
    assert.equal(c, ours);
    return at;
  })).ok;
  assert.equal(await verdict(1n), true);
  assert.equal(await verdict(0n), false);
});
