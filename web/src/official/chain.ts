// Live reads of the official pool from public BNB Chain RPCs.
import { createPublicClient, fallback, http, parseAbi } from "viem";
import { POOL_ABI, soon, verifierCode } from "../chain.ts";
import { COMMITMENTS_ABI } from "../ticket.ts";
import { OFFICIAL, type OfficialChain } from "./checks.ts";

/** Public endpoints that allow browser reads and still serve older transactions; the next one is used when one fails. */
export const MAINNET_RPCS = ["https://bsc-dataseed.bnbchain.org", "https://bsc.drpc.org", "https://bsc-dataseed1.defibit.io"];
export const mainnet = createPublicClient({ transport: fallback(MAINNET_RPCS.map((url) => http(url, { timeout: 8000, retryCount: 1 }))) });

const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const ABI = parseAbi([
  "struct Asset { bool enabled; uint256 minAmount; uint256 vettingFeeBPS; uint256 maxRelayFee; }",
  "function assets(address) view returns (Asset)",
  "function poolVault() view returns (address)",
  "function keystore() view returns (address)",
  "function aspRegistry() view returns (address)",
  "function paused() view returns (bool)",
]);
const pool = { address: OFFICIAL.poolVault, abi: ABI } as const;

export const officialChain: OfficialChain = {
  entrypointPool: () => soon(mainnet.readContract({ address: OFFICIAL.entrypoint, abi: ABI, functionName: "poolVault" })),
  poolKeystore: () => soon(mainnet.readContract({ ...pool, functionName: "keystore" })),
  poolAspRegistry: () => soon(mainnet.readContract({ ...pool, functionName: "aspRegistry" })),
  paused: () => soon(mainnet.readContract({ ...pool, functionName: "paused" })),
  bnb: () => soon(mainnet.readContract({ address: OFFICIAL.entrypoint, abi: ABI, functionName: "assets", args: [NATIVE] })),
  commitments: (c) => soon(mainnet.readContract({ address: OFFICIAL.poolVault, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] })),
  spentNullifiers: (n) => soon(mainnet.readContract({ address: OFFICIAL.poolVault, abi: POOL_ABI, functionName: "spentNullifiers", args: [n] })),
  verifierCode: (circuit) => soon(verifierCode(mainnet, OFFICIAL.poolVault, circuit)),
};
