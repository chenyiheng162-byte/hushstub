// What the page checks about 0xbow's official Privacy Pools v2 deployment on BNB Chain mainnet.
// Pure apart from the injected reads, so the tests run it in Node. No wallet, no key, nothing signed or sent.
import { formatEther } from "viem";
import { check, read, type Result } from "../replay/steps.ts";
import { decodeTransact, keyIsInCode, type Groth16Verify, type TxRecord } from "../replay/verify.ts";
import vkeys from "../replay/vkeys.json" with { type: "json" };
import type { Hex } from "../ticket.ts";

/** From https://docs.privacypools.com/deployments/bnb; the page checks that the contracts name each other. */
export const OFFICIAL = {
  chainId: 56,
  entrypoint: "0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3",
  poolVault: "0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed",
  keystore: "0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71",
  aspRegistry: "0x259C0BEa1d783c202509BD3b2688d23b8AEf58B0",
  relayer: "0x9e2f1B234953F46c6091636290E9035618EA3C07",
} as const;
/** A private transfer that 0xbow's relayer sent on 23 December 2026. Not ours: we do not know who paid whom. */
export const OFFICIAL_PAYMENT: Hex = "0xe1c985117994f026e324d6372e53253e3e4814af5b0db21fd97af27242aa0a68";

export interface OfficialChain {
  entrypointPool(): Promise<string>; poolKeystore(): Promise<string>; poolAspRegistry(): Promise<string>;
  paused(): Promise<boolean>; bnb(): Promise<{ enabled: boolean; minAmount: bigint }>;
  commitments(c: bigint): Promise<bigint>; spentNullifiers(n: bigint): Promise<bigint>; verifierCode(circuit: string): Promise<string>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const keys = vkeys as Record<string, unknown>;
/** An absent chain, or one that fails to answer, gives "not checked". Never a pass. */
const ask = (name: string, chain: OfficialChain | undefined, call: (c: OfficialChain) => Promise<boolean>) =>
  read(name, chain && (() => call(chain)));

/** Is this the official pool, is it open, and does it run the circuits our tickets use? */
export function poolChecks(chain?: OfficialChain): Promise<Result[]> {
  return Promise.all([
    ask("The official Entrypoint names this PoolVault", chain, async (c) => same(await c.entrypointPool(), OFFICIAL.poolVault)),
    ask("The PoolVault uses the official Keystore and ASPRegistry", chain, async (c) =>
      same(await c.poolKeystore(), OFFICIAL.keystore) && same(await c.poolAspRegistry(), OFFICIAL.aspRegistry)),
    ask("The pool is not paused", chain, async (c) => !(await c.paused())),
    ask("The pool takes BNB deposits", chain, async (c) => (await c.bnb()).enabled),
    ask(`Its verifier contracts hold the same ${Object.keys(keys).length} circuit keys as our demo pool`, chain, async (c) =>
      (await Promise.all(Object.entries(keys).map(async ([name, key]) => keyIsInCode(key, await c.verifierCode(name))))).every(Boolean)),
  ]);
}

/** The checks the replay makes on our own payment, made on a stranger's. */
export async function paymentChecks(tx: TxRecord, groth16: Groth16Verify, chain?: OfficialChain): Promise<Result[]> {
  const t = decodeTransact(tx.input);
  return [
    check("Succeeded on chain, sent to the official PoolVault by 0xbow's relayer",
      tx.status === "success" && same(tx.to, OFFICIAL.poolVault) && same(tx.from, OFFICIAL.relayer)),
    check(`Zero-knowledge proof verifies (${t.circuit}, the circuit of a Hushstub ticket payment)`,
      t.circuit === "transact_1x2" && await groth16(keys[t.circuit], t.publicSignals, t.proof)),
    check("Proof is bound to this relayer and these encrypted notes", t.context === t.recomputedContext && same(t.processor, tx.from)),
    await ask("The pool holds both new commitments, stamped with the block time", chain, async (c) =>
      (await Promise.all(t.commitments.map((x) => c.commitments(x)))).every((at) => at === BigInt(tx.timestamp))),
    await ask("The note it spent cannot be spent again", chain, async (c) =>
      (await Promise.all(t.nullifiers.map((n) => c.spentNullifiers(n)))).every((n) => n > 0n)),
  ];
}

/** Everything a stranger can read from the payment. */
export function visible(tx: TxRecord): [string, string][] {
  const t = decodeTransact(tx.input);
  return [
    ["Sender", `${tx.from}, 0xbow's relayer`],
    ["Payer", "not shown"], ["Payee", "not shown"], ["Amount paid", "not shown"],
    ["Left the pool", `${formatEther(t.amountOut)} BNB, to the relayer`],
  ];
}

/** The door's one chain read, against the official pool: it knows its own payment and not our testnet ticket. */
export function doorChecks(tx: TxRecord, ourTicket: bigint, chain?: OfficialChain): Promise<Result[]> {
  const [theirs] = decodeTransact(tx.input).commitments;
  return Promise.all([
    ask("Asked about that transfer, the official pool says it is there", chain, async (c) => (await c.commitments(theirs)) > 0n),
    ask("Asked about our testnet ticket, it says it is not: that ticket would be refused", chain, async (c) => (await c.commitments(ourTicket)) === 0n),
  ]);
}
