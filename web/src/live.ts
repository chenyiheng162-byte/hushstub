// Read-only proof for visitors of the static page: the real testnet payment, fetched from a public RPC.
// No backend, no wallet, no key.
import { createPublicClient, fallback, formatEther, http, parseAbi, parseEther, parseEventLogs } from "viem";
import deployment from "../../deployment.chain97.json";
import { mainnet } from "./official/chain.ts";
import { OFFICIAL } from "./official/checks.ts";
import { COMMITMENTS_ABI, type CommitmentLookup, type Hex } from "./ticket.ts";

/** Independent public endpoints that allow browser reads; the next one is used when one fails. */
export const RPCS = ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet.drpc.org", "https://data-seed-prebsc-1-s1.bnbchain.org:8545"];
/** The private ticket payment from the public testnet run of test/e2e.ts (price 0.0002 tBNB). */
export const PAYMENT: Hex = "0xab5b1a6803b6a2aab606539737e7b689b46cface139c59e2fd66fa5c9645a78d";
const PRICE = parseEther("0.0002");
const client = createPublicClient({ transport: fallback(RPCS.map((url) => http(url, { timeout: 8000, retryCount: 1 }))) });

/** The chain each pool this page can read lives on. A door list naming any other pair is refused, so test money never passes as BNB. */
export function chainOf(pool: string): number {
  if (pool.toLowerCase() === OFFICIAL.poolVault.toLowerCase()) return OFFICIAL.chainId;
  if (pool.toLowerCase() === deployment.poolAddress.toLowerCase()) return 97; // deployment.chain97.json
  throw new Error("Door list is for another pool");
}
/** The door's lookup, straight from the public chain: our own testnet pool or the official mainnet one, no other. */
export const liveLookup: CommitmentLookup = async (pool, c) => {
  const from = chainOf(pool) === OFFICIAL.chainId ? mainnet : client;
  return from.readContract({ address: pool, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] });
};
const EVENTS = parseAbi([
  "event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)",
]);

export async function readPayment(hash: Hex = PAYMENT, price = PRICE): Promise<string[]> {
  if ((await client.getChainId()) !== 97) throw new Error("RPC is not BSC testnet");
  const pool = deployment.poolAddress as Hex;
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const event = parseEventLogs({ abi: EVENTS, logs: receipt.logs }).find((l) => l.address.toLowerCase() === pool.toLowerCase());
  if (tx.to?.toLowerCase() !== pool.toLowerCase() || !event) throw new Error("This is not a PoolVault payment");
  const stored = await Promise.all(event.args.outputCommitments.map((c) =>
    client.readContract({ address: pool, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] })));
  const hasPrice = tx.input.includes(price.toString(16).padStart(64, "0"));
  return [
    `block ${receipt.blockNumber}, status ${receipt.status}`,
    `sender    ${tx.from}  (the relayer, not the buyer)`,
    `to        ${tx.to}  (PoolVault)`,
    `value     ${formatEther(tx.value)} tBNB`,
    `withdrawn ${formatEther(event.args.withdrawnValue)} tBNB (nothing left the pool)`,
    `ticket price ${formatEther(price)} tBNB as a calldata word: ${hasPrice ? "FOUND" : "not found"}`,
    ...event.args.outputCommitments.map((c, i) =>
      `new commitment ${i + 1}: 0x${c.toString(16).slice(0, 20)}…  PoolVault.commitments() = ${stored[i]} ${stored[i] > 0n ? "(on chain)" : "(missing)"}`),
    "",
    "The door makes that same commitments() read for a ticket.",
  ];
}
