// Saves the real public-testnet transactions the static page replays (web/public/replay.json).
// The page fetches the same transactions again from a public RPC; this copy is only its labelled fallback,
// plus the list of state-tree leaves, which free RPCs will not serve as one log query.
import { writeFileSync } from "node:fs";
import { createPublicClient, http, type Hex } from "viem";
import deployment from "../deployment.chain97.json" with { type: "json" };
import { TXS } from "../web/src/replay/round.ts";
import { leavesOf, type TxRecord } from "../web/src/replay/verify.ts";

const client = createPublicClient({ transport: http(process.env.RPC ?? "https://bsc-testnet-rpc.publicnode.com") });
const records: Record<string, TxRecord> = {};
for (const [name, hash] of Object.entries(TXS)) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  records[name] = { hash, from: tx.from, to: tx.to!, value: String(tx.value), input: tx.input, status: receipt.status,
    blockNumber: Number(receipt.blockNumber), timestamp: Number(block.timestamp),
    logs: receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })) };
}
// Every leaf the pool inserted, from deployment up to the last replayed transaction.
const last = Math.max(...Object.values(records).map((r) => r.blockNumber));
const leaves: string[] = [];
for (let from = deployment.deploymentBlock; from <= last; from += 10000) {
  const logs = await client.getLogs({ address: deployment.poolAddress as Hex, fromBlock: BigInt(from), toBlock: BigInt(Math.min(last, from + 9999)) });
  for (const l of leavesOf(deployment.poolAddress, logs.map((x) => ({ address: x.address, topics: x.topics as Hex[], data: x.data })))) {
    if (l.start !== leaves.length) throw new Error(`leaf gap at ${l.start}, have ${leaves.length}`);
    leaves.push(...l.leaves.map(String));
  }
}
writeFileSync(new URL("../web/public/replay.json", import.meta.url), JSON.stringify({
  note: "Recorded copy of public BSC testnet transactions from our own test run, 24 December 2026. No real money.",
  records, leaves,
}));
console.log(`${Object.keys(records).length} transactions, ${leaves.length} leaves`);
