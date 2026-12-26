// One whole round on the chain inside a tab, with real proofs: used by scripts/tab-snapshot.ts and scripts/tab-check.ts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, parseEther, toFunctionSelector } from "viem";
import { cashOut, chainLookup, createEvent, newIdentity, openSession, payInvite, poseidon, publicClient, topUp } from "../web/src/pool.ts";
import type { Tab } from "../web/src/tab/backend.ts";
import { circuitCids, circuitUrl } from "../web/src/circuits.ts";
import { ABI } from "../web/src/replay/verify.ts";
import { usedKey, verifyTicket, type Hex } from "../web/src/ticket.ts";

const CIRCUITS = ["deposit", "transact_1x1", "transact_1x2", "transact_2x1"];
/** The stack's cached copy when there is one. */
export async function cachedCircuit(url: string): Promise<Response> {
  const cid = CIRCUITS.flatMap(circuitCids).find((c) => url.endsWith(c) || circuitUrl(c) === url);
  const file = new URL(`../stack/.run/circuits/${cid}`, import.meta.url);
  return cid && existsSync(file) ? new Response(readFileSync(file)) : url.startsWith("./") ? new Response(null, { status: 404 }) : fetch(url);
}

export async function round({ cfg, chain }: Tab, say: (s: string) => void) {
  const host = await openSession(cfg, newIdentity()), guest = await openSession(cfg, newIdentity());
  const { door, invites } = await createEvent(cfg, host, "Tab night", "0.01", 3);
  const note = await topUp(cfg, guest, parseEther("0.05"), say);
  const first = await payInvite(cfg, guest, invites[0], note.commitment, say);
  assert.equal(first.change?.value, String(parseEther("0.04")));
  const second = await payInvite(cfg, guest, invites[1], first.change!.commitment, say);
  const tx = await publicClient(cfg).getTransaction({ hash: first.hash! });
  assert.equal(tx.from.toLowerCase(), cfg.relayer.toLowerCase());
  for (const secret of [guest.address, host.address]) assert.ok(!tx.input.toLowerCase().includes(secret.slice(2).toLowerCase()));

  const hash = await poseidon(), look = chainLookup(cfg);
  const check = (t = first.ticket, used = new Set<string>()) => verifyTicket(t, door, used, hash, look);
  assert.equal((await check()).ok, true);
  assert.equal((await check(first.ticket, new Set([usedKey(first.ticket)]))).ok, false);
  assert.match((await check({ ...first.ticket, value: "1" })).reason, /price/);

  // The contracts, not the page, refuse a repeated payment and a proof made for other outputs.
  const refusal = (data: Hex) => chain.request("eth_call", [{ from: cfg.relayer, to: tx.to, data }]).then(() => "accepted", (e) => e.data as string);
  const errorId = (name: string) => toFunctionSelector(`${name}()`);
  assert.equal(await refusal(tx.input), errorId("PoolVault_CommitmentAlreadyUsed"), "the same payment twice");
  const { args } = decodeFunctionData({ abi: ABI, data: tx.input });
  const [proof, params, notes] = args as any;
  const signals = proof.pubSignals.map((s: bigint[], i: number) => (i === 1 ? [s[0] + 1n, ...s.slice(1)] : s));
  const forged = encodeFunctionData({ abi: ABI, functionName: "transact", args: [{ ...proof, pubSignals: signals }, params, notes] });
  assert.equal(await refusal(forged), errorId("PoolVault_InvalidTransactProof"), "another ticket under the same proof");

  const out = await cashOut(cfg, host, door, say);
  assert.equal(out.count, 2);
  assert.ok((await publicClient(cfg).getBalance({ address: host.address })) >= parseEther("1.02"));
  assert.equal((await check(second.ticket)).ok, true);
  return first.ticket;
}
/** snarkjs keeps worker threads alive. */
export const quit = () => (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
