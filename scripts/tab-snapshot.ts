// Writes web/public/tab.json: the event logs, storage slots and code hashes of our BSC testnet deployment that a round
// needs, so the chain in a browser tab starts from one fixed block. Contract code is not saved; the page reads it from a public RPC.
import { writeFileSync } from "node:fs";
import { createPublicClient, http, keccak256, type Hex } from "viem";
import deployment from "../deployment.chain97.json" with { type: "json" };
import { RPCS } from "../web/src/live.ts";
import { openTab, publicRpc } from "../web/src/tab/backend.ts";
import type { Snapshot } from "../web/src/tab/state.ts";
import { cachedCircuit, quit, round } from "../test/tab-round.ts";

const client = createPublicClient({ transport: http(RPCS[0]) });
const block = Number(await client.getBlockNumber()) - 5;
const { timestamp } = await client.getBlock({ blockNumber: BigInt(block) });
const { deploymentBlock, ...contracts } = deployment;
const address = Object.values(contracts).map((a) => a.toLowerCase() as Hex);
const logs: Snapshot["logs"] = [];
for (let from = deploymentBlock; from <= block; from += 10_000)
  for (const l of await client.getLogs({ address, fromBlock: BigInt(from), toBlock: BigInt(Math.min(block, from + 9_999)) }))
    logs.push({ address: l.address.toLowerCase() as Hex, topics: l.topics as Hex[], data: l.data, blockNumber: Number(l.blockNumber), transactionHash: l.transactionHash, logIndex: l.logIndex });
// The mock ASP's signer, relayer and faucet of our deployment. In a tab it is only an address: nothing is signed for it.
const operator = (await client.getTransaction({ hash: "0xab5b1a6803b6a2aab606539737e7b689b46cface139c59e2fd66fa5c9645a78d" })).from.toLowerCase() as Hex;
const snapshot: Snapshot = { note: "Public BSC testnet state of our own Privacy Pools v2 deployment. No real money.", block, timestamp: Number(timestamp), operator, code: {}, slots: {}, logs };

const rpc = publicRpc(RPCS);
const codes: Record<string, Hex> = {};
const tab = await openTab(snapshot, async (method, params) => {
  const v = await rpc(method, params);
  if (method === "eth_getCode" && v !== "0x") codes[params[0] as string] = keccak256(v);
  return v;
}, cachedCircuit);
await round(tab, console.log);
// Slots of notes made in this very run are zero on the public chain and would never be read again.
const slots = Object.fromEntries(Object.entries(tab.chain.state.seen).map(([a, s]) => [a,
  Object.fromEntries(Object.entries(s).filter(([slot, v]) => v !== "0x0" || BigInt(slot) < 2n ** 32n))]));
writeFileSync(new URL("../web/public/tab.json", import.meta.url), JSON.stringify({ ...snapshot, code: codes, slots }));
console.log(`block ${block}: ${logs.length} logs, ${Object.keys(codes).length} contracts, ${Object.values(slots).flatMap(Object.keys).length} slots`);
await quit();
