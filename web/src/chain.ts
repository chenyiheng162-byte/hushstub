// Read-only helpers shared by the replay of our testnet round and the look at the official pool.
import { encodeAbiParameters, keccak256, parseAbi, parseAbiParameters, type PublicClient } from "viem";
import type { Hex } from "./ticket.ts";
import type { TxRecord } from "./replay/verify.ts";

/** Free RPCs sometimes hang instead of failing. A visitor waits this long at most. */
const PATIENCE = 12_000;
export const soon = <T>(job: Promise<T>) => new Promise<T>((ok, no) => {
  const timer = setTimeout(() => no(new Error("public RPC did not answer in time")), PATIENCE);
  job.then(ok, no).finally(() => clearTimeout(timer));
});

export async function fetchTx(client: PublicClient, hash: Hex): Promise<TxRecord> {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return { hash, from: tx.from, to: tx.to!, value: String(tx.value), input: tx.input, status: receipt.status,
    blockNumber: Number(receipt.blockNumber), timestamp: Number(block.timestamp),
    logs: receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })) };
}

export const POOL_ABI = parseAbi([
  "struct Verifier { address addr; bytes4 selector; }",
  "function spentNullifiers(uint256) view returns (uint256)",
  "function depositVerifier() view returns (address)",
  "function verifiers(bytes32) view returns (Verifier)",
]);

/** Bytecode of the verifier contract that `pool` uses for this circuit. */
export async function verifierCode(client: PublicClient, pool: Hex, circuit: string): Promise<string> {
  let address: Hex;
  if (circuit === "deposit") address = await client.readContract({ address: pool, abi: POOL_ABI, functionName: "depositVerifier" });
  else {
    const [n, m] = circuit.replace("transact_", "").split("x").map(BigInt);
    const key = keccak256(encodeAbiParameters(parseAbiParameters("uint256, uint256"), [n, m]));
    address = (await client.readContract({ address: pool, abi: POOL_ABI, functionName: "verifiers", args: [key] })).addr;
  }
  return (await client.getCode({ address })) ?? "0x";
}
