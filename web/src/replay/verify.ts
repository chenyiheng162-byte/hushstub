// Pure checks over public transaction data. No keys, no SDK session: used by the replay page and the tests.
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, parseAbiParameters, parseEventLogs } from "viem";
import type { Hex, Poseidon } from "../ticket.ts";

export interface Log { address: string; topics: Hex[]; data: Hex }
export interface TxRecord {
  hash: Hex; from: string; to: string; value: string; input: Hex; status: string;
  blockNumber: number; timestamp: number; logs: Log[];
}
export interface Groth16Proof { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string }
export type Groth16Verify = (vkey: unknown, publicSignals: string[], proof: Groth16Proof) => Promise<boolean>;

export const ABI = parseAbi([
  "struct NoteData { bytes32 hint; bytes data; }",
  "struct TransactParams { address processor; bytes data; }",
  "struct TransactProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[][] pubSignals; }",
  "struct DepositProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[4] pubSignals; }",
  "function transact(TransactProof _proof, TransactParams _transactParams, NoteData[] _noteData)",
  "function deposit(DepositProof _proof, NoteData _noteData, bytes _aspCiphertext) payable",
  "function updateASPRoot(uint256 _aspRoot, bytes _ipfsCID)",
  "function setAuthPolicy(uint256 _authDigest, uint256 _nullifyingKeyHash)",
  "function setViewingKey(bytes32 _viewingKey)",
]);
const EVENTS = parseAbi(["event LeavesInserted(uint256[] _newLeaves, uint256 _root, uint256 _startIndex)"]);
/** BN254 scalar field. */
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
/** Constants.COMMITMENT_LEAF_TAG in the v2 contracts. */
export const COMMITMENT_LEAF_TAG = 3791694183000795315792098099581407680958131641292811872617553086713867485913n;

type Points = { pA: readonly [bigint, bigint]; pB: readonly (readonly [bigint, bigint])[]; pC: readonly [bigint, bigint] };
/** Solidity calldata keeps each pB pair swapped compared with the snarkjs proof object. */
const toProof = ({ pA, pB, pC }: Points): Groth16Proof => ({
  pi_a: [String(pA[0]), String(pA[1]), "1"],
  pi_b: [[String(pB[0][1]), String(pB[0][0])], [String(pB[1][1]), String(pB[1][0])], ["1", "0"]],
  pi_c: [String(pC[0]), String(pC[1]), "1"],
  protocol: "groth16", curve: "bn128",
});

export function decodeTransact(input: Hex) {
  const call = decodeFunctionData({ abi: ABI, data: input });
  if (call.functionName !== "transact") throw new Error("not a PoolVault.transact call");
  const [proof, params, notes] = call.args;
  const s = proof.pubSignals;
  const context = BigInt(keccak256(encodeAbiParameters(
    parseAbiParameters("(address processor, bytes data), (bytes32 hint, bytes data)[]"), [params, notes]))) % FIELD;
  return {
    proof: toProof(proof), publicSignals: s.flat().map(String), circuit: `transact_${s[0].length}x${s[1].length}`,
    nullifiers: [...s[0]], commitments: [...s[1]], stateRoot: s[2][0], aspRoot: s[4][0], amountOut: s[5][0],
    context: s[7][0], recomputedContext: context, processor: params.processor,
  };
}

export function decodeDeposit(input: Hex) {
  const call = decodeFunctionData({ abi: ABI, data: input });
  if (call.functionName !== "deposit") throw new Error("not an Entrypoint.deposit call");
  const [proof, note] = call.args;
  const s = proof.pubSignals;
  const context = BigInt(keccak256(encodeAbiParameters(parseAbiParameters("(bytes32 hint, bytes data)"), [note]))) % FIELD;
  return { proof: toProof(proof), publicSignals: s.map(String), commitment: s[0], value: s[2], context: s[3], recomputedContext: context };
}

export function aspRootOf(input: Hex): bigint {
  const call = decodeFunctionData({ abi: ABI, data: input });
  if (call.functionName !== "updateASPRoot") throw new Error("not an ASPRegistry.updateASPRoot call");
  return call.args[0];
}

/** The state-tree insertions the pool logged. */
export function leavesOf(pool: string, logs: Log[]) {
  const own = logs.filter((l) => l.address.toLowerCase() === pool.toLowerCase());
  return parseEventLogs({ abi: EVENTS, logs: own as never }).map((l) => {
    const a = (l as unknown as { args: { _newLeaves: readonly bigint[]; _root: bigint; _startIndex: bigint } }).args;
    return { leaves: [...a._newLeaves], root: a._root, start: Number(a._startIndex) };
  });
}

interface VerificationKey { vk_alpha_1: string[]; vk_beta_2: string[][]; vk_gamma_2: string[][]; vk_delta_2: string[][]; IC: string[][] }
/** A Groth16 verifier contract carries its key as constants: is every number of `vkey` in that bytecode? */
export function keyIsInCode(vkey: unknown, code: string): boolean {
  const k = vkey as VerificationKey;
  const numbers = [k.vk_alpha_1.slice(0, 2), ...[k.vk_beta_2, k.vk_gamma_2, k.vk_delta_2].flatMap((p) => p.slice(0, 2)),
    ...k.IC.map((p) => p.slice(0, 2))].flat();
  const hex = code.toLowerCase();
  return numbers.every((n) => hex.includes(BigInt(n).toString(16)));
}

/** Root of a LeanIMT: pairs are hashed level by level, an unpaired node moves up unchanged. */
export function leanRoot(hash: Poseidon, leaves: bigint[]): bigint {
  let level = leaves;
  while (level.length > 1) {
    const next: bigint[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? BigInt(hash([level[i], level[i + 1]])) : level[i]);
    level = next;
  }
  return level[0] ?? 0n;
}

/** Is `value` written anywhere in the bytes a public observer gets from this transaction?
 *  An address is searched as its 20 bytes, so a packed copy counts too; anything else as a 32-byte word. */
export function appearsIn(record: TxRecord, value: bigint | string): boolean {
  const address = typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value);
  const word = address ? value.slice(2).toLowerCase() : BigInt(value).toString(16).padStart(64, "0");
  return [record.input, ...record.logs.flatMap((l) => [...l.topics, l.data])].some((h) => h.toLowerCase().includes(word));
}
