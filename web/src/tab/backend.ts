// What stack/stack.ts does on a developer's machine, for one browser tab: chain, relayer, mock ASP, faucet, circuit files.
// It answers fetch() for one made-up origin, so the SDK and pool.ts run unchanged.
import { x25519 } from "@noble/curves/ed25519.js";
import { encodeFunctionData, parseEther, toHex } from "viem";
import deployment from "../../../deployment.chain97.json" with { type: "json" };
import { circuitCids, circuitSources } from "../circuits.ts";
import { poseidon, type StackConfig } from "../pool.ts";
import { freeQuote } from "../relayer-quote.ts";
import { ABI, leanRoot } from "../replay/verify.ts";
import type { Hex } from "../ticket.ts";
import { TabChain } from "./chain.ts";
import type { Rpc, Snapshot } from "./state.ts";

const BASE = "https://hushstub-tab.invalid"; // .invalid never resolves (RFC 2606): a request that slips past goes nowhere
/** PoolVault.transact, the only call the relayer forwards. */
const TRANSACT = encodeFunctionData({ abi: ABI, functionName: "transact", args: [
  { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [] }, { processor: deployment.poolAddress as Hex, data: "0x" }, []] }).slice(0, 10);

/** One request to the first public endpoint that answers; endpoints that hang are given up on. */
export function publicRpc(urls: string[], patience = 6_000): Rpc {
  let id = 0, good = 0;
  return async (method, params) => {
    let last: unknown;
    for (let i = 0; i < urls.length * 2; i++) {
      const url = urls[(good + i) % urls.length];
      try {
        const r = await outside(url, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(patience),
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
        const j = await r.json();
        if (j.error || j.result === undefined) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
        good = (good + i) % urls.length;
        return j.result;
      } catch (e) { last = e; }
    }
    throw new Error(`No public BSC testnet RPC answered (${(last as Error)?.message ?? "no reply"})`);
  };
}
const outside: typeof fetch = globalThis.fetch.bind(globalThis);

/**
 * Download hosts answer 503 now and then, and a connection can drop half way through a 25 MB file (the browser then says only
 * "network error"), or stop sending without dropping. Each source is tried, twice, for the whole file, and the last reason is said
 * in words. `patience` is how long a source may send nothing before the next one is asked.
 */
export async function download(urls: string[], get: (url: string) => Promise<Response>, onBytes: (n: number) => void = () => {}, patience = 30_000): Promise<Uint8Array<ArrayBuffer>> {
  let why = "unknown circuit file";
  for (const url of [...urls, ...urls]) {
    let seen = 0, timer: ReturnType<typeof setTimeout> | undefined, open: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error("the download stalled")), patience);
    })]).finally(() => clearTimeout(timer));
    try {
      const r = await within(get(url));
      if (!r.ok || !r.body) { why = `HTTP ${r.status}`; continue; }
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (const reader = (open = r.body.getReader()); ; ) {
        const { done, value } = await within(reader.read());
        if (done) break;
        parts.push(value as Uint8Array<ArrayBuffer>);
        seen += value.length;
        onBytes(value.length);
      }
      return new Uint8Array(await new Blob(parts).arrayBuffer());
    } catch (e) {
      onBytes(-seen); // the progress line counts only what was kept
      void open?.cancel().catch(() => {});
      const m = (e as Error).message;
      why = /^(network error|failed to fetch|load failed)$/i.test(m) ? "the connection dropped" : m;
    }
  }
  throw new Error(`circuit download failed (${why}); press the button again to retry`);
}

export interface Tab { cfg: StackConfig; chain: TabChain; close(): void }

export async function openTab(snapshot: Snapshot, rpc: Rpc, circuit: (url: string) => Promise<Response> = (url) => outside(url)): Promise<Tab> {
  const chain = await TabChain.open(rpc, snapshot);
  const hash = await poseidon();
  const relayer = snapshot.operator;
  const { poolAddress, entrypointAddress, keystoreAddress, aspRegistryAddress, deploymentBlock } = deployment as Omit<StackConfig, "base" | "chainId" | "relayer">;
  const cfg: StackConfig = { chainId: 97, base: BASE, relayer, deploymentBlock, network: "tab", poolAddress, entrypointAddress, keystoreAddress, aspRegistryAddress,
    // The SDK's own downloads time out quickly, so the files are here before it asks.
    async warm(names, say) {
      const mine = (progress = (bytes: number) => say(`Downloading 0xbow's circuits: ${(bytes / 1e6).toFixed(1)} MB so far`));
      try { await Promise.all(names.flatMap(circuitCids).map(file)); } finally { if (progress === mine) progress = () => {}; }
    } };

  // Circuit files, kept for the life of the tab.
  const files = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  let got = 0;
  let progress = (_bytes: number) => {};
  const file = (cid: string) => {
    let f = files.get(cid);
    if (!f) {
      files.set(cid, (f = download(circuitSources(cid), circuit, (n) => progress((got += n)))));
      f.catch(() => files.delete(cid));
    }
    return f;
  };

  // The mock ASP: approves whatever it is asked to and publishes the root as the registry's real postman address.
  const approved: bigint[] = [];
  let published = 0n;
  const aspKey = toHex(x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32))));
  async function approve(label: string) {
    const leaf = BigInt(hash([label]));
    if (!approved.includes(leaf)) approved.push(leaf);
    const root = leanRoot(hash, approved);
    if (root === published) return;
    const tx = await chain.send({ from: relayer, to: aspRegistryAddress, data: encodeFunctionData({ abi: ABI, functionName: "updateASPRoot", args: [root, `0x${"00".repeat(32)}`] }) });
    if (chain.receipts.get(tx).status !== "0x1") throw new Error("the ASP registry refused the new root");
    published = root;
  }
  function asp(path: string): unknown {
    if (path === "/health") return { status: "ok" };
    if (path === "/public-key") return { publicKey: aspKey };
    if (path === "/association-set/root") return { root: String(published) };
    if (path === "/association-set/leaves") return { leaves: approved.map(String) };
    const label = path.match(/^\/labels\/(\d+)\/status$/);
    return label ? { status: approved.includes(BigInt(label[1])) ? "approved" : "pending" } : undefined;
  }

  async function answer(path: string, body: any): Promise<unknown> {
    if (path === "/rpc") {
      const one = async (c: any) => {
        try { return { jsonrpc: "2.0", id: c.id, result: await chain.request(c.method, c.params) }; }
        catch (e: any) { return { jsonrpc: "2.0", id: c.id, error: { code: e.code ?? -32000, message: e.message, data: e.data } }; }
      };
      return Array.isArray(body) ? Promise.all(body.map(one)) : one(body);
    }
    if (path.startsWith("/asp/")) return asp(path.slice(4));
    if (path === "/faucet") return await chain.give(body.address, BigInt(body.amount ?? 0) + parseEther("1")), { ok: true };
    if (path === "/approve") return await approve(body.label), { ok: true };
    if (path === "/relay") {
      const { to, data, value } = body.tx ?? {};
      if (String(to).toLowerCase() !== poolAddress.toLowerCase() || !String(data).startsWith(TRANSACT) || BigInt(value ?? 0) !== 0n)
        throw new Error("relayer only forwards PoolVault.transact with no value");
      const tx = { from: relayer, to, data };
      await chain.request("eth_estimateGas", [tx]); // reverts before it is sent
      return { hash: await chain.send(tx) };
    }
    return freeQuote(path, body, relayer);
  }

  const before = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://page.invalid");
    if (url.origin !== BASE) return before(input as RequestInfo, init);
    try {
      if (url.pathname.startsWith("/ipfs/")) return new Response(await file(url.pathname.slice(6)));
      const text = input instanceof Request ? await input.text() : init?.body;
      const v = await answer(url.pathname, text ? JSON.parse(String(text)) : undefined);
      return v === undefined ? Response.json({ error: "not found" }, { status: url.pathname.startsWith("/asp/") ? 501 : 404 }) : Response.json(v);
    } catch (e) { return Response.json({ error: String((e as Error).message ?? e).slice(0, 500) }, { status: 500 }); }
  };

  return { cfg, chain, close() { globalThis.fetch = before; } };
}
