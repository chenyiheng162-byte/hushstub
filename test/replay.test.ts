// Runs the whole walkthrough on the saved public-testnet transactions, with no network:
// real proofs, real tree. Current contract state is stood in for by a stub and tested as such.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { groth16 } from "snarkjs";
import { poseidon } from "../web/src/pool.ts";
import { commitmentOf } from "../web/src/ticket.ts";
import { TXS } from "../web/src/replay/round.ts";
import { ALL_TXS, CHEATS, STEPS, type Round } from "../web/src/replay/steps.ts";
import { appearsIn, decodeTransact } from "../web/src/replay/verify.ts";

const json = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const saved = json("../web/public/replay.json");
const sample = json("../web/public/sample.json");
/** Bytecode of the pool's own verifier contracts, read from public BSC testnet on 24 December 2026. */
const verifiers = json("./fixtures/verifier-code.json");
const hash = await poseidon();
const known = commitmentOf(hash, sample.tickets.genuine);
const round: Round = {
  tx: saved.records, leaves: saved.leaves.map(BigInt), door: sample.door, ticket: sample.tickets.genuine, hash,
  groth16: (k, s, p) => groth16.verify(k as never, s, p as never),
  chain: { commitments: async (c) => (c === known ? 1n : 0n), spentNullifiers: async () => 1n, verifierCode: async (c) => verifiers[c] },
};
after(async () => { await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate(); });

test("the saved copy covers every replayed transaction, and the ticket is from that payment", () => {
  for (const name of ALL_TXS) assert.equal(saved.records[name].hash, TXS[name]);
  assert.equal(sample.payment, TXS.payment);
});

for (const step of STEPS) test(`step "${step.id}" passes on the recorded transactions`, async () => {
  const results = await step.run(round);
  assert.ok(results.length);
  assert.deepEqual(results.filter((r) => r.status !== "pass"), []);
});

for (const cheat of CHEATS) test(`cheat "${cheat.id}" is refused`, async () => {
  assert.equal((await cheat.run(round)).rejected, true);
});

test("without an RPC, chain reads are reported as not checked, never as passed", async () => {
  const offline: Round = { ...round, chain: undefined };
  for (const id of ["deposit", "pay", "door", "cashout", "two"]) {
    const results = await STEPS.find((s) => s.id === id)!.run(offline);
    assert.ok(results.some((r) => r.status === "skip"), id);
    assert.ok(!results.some((r) => r.status === "fail"), id);
  }
  await assert.rejects(CHEATS.find((c) => c.id === "rehash")!.run(offline), /RPC/);
});

test("a tampered record is caught", async () => {
  const dropped = { ...round, leaves: round.leaves.slice(1) };
  assert.ok((await STEPS.find((s) => s.id === "pay")!.run(dropped)).some((r) => r.status === "fail"));
  const t = decodeTransact(saved.records.payment.input);
  const later = { ...saved.records.payment, from: saved.records.deposit.from };
  assert.equal(t.processor.toLowerCase(), saved.records.payment.from.toLowerCase());
  assert.ok((await STEPS.find((s) => s.id === "pay")!.run({ ...round, tx: { ...round.tx, payment: later } })).some((r) => r.status === "fail"));
});

const failures = async (id: string, r: Round) =>
  (await STEPS.find((s) => s.id === id)!.run(r)).filter((x) => x.status === "fail").map((x) => x.name);

test("a reverted transaction, or one sent to another contract, is caught", async () => {
  for (const [id, name] of [["join", "joinPolicy"], ["deposit", "deposit"], ["screen", "screen"], ["pay", "payment"], ["cashout", "cashout"], ["two", "twoTickets"]] as const)
    for (const change of [{ status: "reverted" }, { to: `0x${"1".repeat(40)}` }]) {
      const found = await failures(id, { ...round, tx: { ...round.tx, [name]: { ...round.tx[name], ...change } } });
      assert.ok(found.some((n) => n.startsWith("Succeeded on chain")), `${id} ${JSON.stringify(change)}`);
    }
});

test("a verification key that is not the pool's is caught", async () => {
  const swapped = { ...round, chain: { ...round.chain!, verifierCode: async () => verifiers.transact_1x1 } };
  assert.deepEqual(await failures("cashout", swapped), []);
  for (const id of ["deposit", "pay", "two"]) assert.equal((await failures(id, swapped)).length, 1, id);
});

test("an address is found in the transaction whether padded or packed", () => {
  const record = saved.records.payment, buyer = saved.records.deposit.from as string;
  assert.equal(appearsIn(record, buyer), false);
  for (const pad of ["0".repeat(24), ""])
    assert.equal(appearsIn({ ...record, input: `${record.input}${pad}${buyer.slice(2)}ff` }, buyer), true);
});
