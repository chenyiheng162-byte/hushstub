// Demo stack: v2 self-deployment + 0xbow mock ASP + relayer + faucet, all bound to 127.0.0.1.
// Default: an anvil fork of BSC testnet (chain 97), deployed on every start, accounts impersonated, no keys.
// With DEPLOYMENT=<file.json> and KEY_FILE=<path>: the fixed contracts on chain 97 itself, signing with a
// throwaway testnet key that deployed them (postman, relayer and faucet). See scripts/deploy.ts.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseEther, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { startEvmMockAsp } from "./mock-asp/evm/startEvmMockAsp.js";
import type { StackConfig } from "../web/src/pool.ts";
import { deployContracts, readKey, type Deployment } from "./deploy-lib.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contracts = join(process.env.UPSTREAM ?? join(root, "upstream"), "packages/contracts");
const bin = (env: string, name: string) => process.env[env] ?? join(root, "node_modules/.bin", name);
const FORK = process.env.FORK_RPC ?? "https://bsc-testnet-rpc.publicnode.com";

// Circuit files come from the pinned upstream commit (IPFS gateways rate-limit) and are cached locally.
// The SDK still checks every file against its own pinned hashes, so this server does not have to be trusted.
// The .wasm and .zkey files are in Git LFS ("media" host); the verification keys are ordinary files.
const PINNED = "0xbow-io/privacy-pools-v2-monorepo";
const COMMIT = "61fac03acd1fc306164ddc234f7fac4147d04493/packages/circuits/build";
async function circuitFile(cid: string): Promise<Buffer | undefined> {
  for (const [name, c] of Object.entries(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) {
    const path = c.wasm === cid ? `${name}/${name}_js/${name}.wasm` : c.provingKey === cid ? `${name}/groth16_pkey.zkey`
      : c.verificationKey === cid ? `${name}/groth16_vkey.json` : undefined;
    if (!path) continue;
    const dir = join(root, "stack/.run/circuits");
    const file = join(dir, cid);
    if (!existsSync(file)) {
      const r = await fetch(path.endsWith(".json") ? `https://raw.githubusercontent.com/${PINNED}/${COMMIT}/${path}`
        : `https://media.githubusercontent.com/media/${PINNED}/${COMMIT}/${path}`);
      if (!r.ok) throw new Error(`circuit download failed: ${r.status} ${path}`);
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${randomBytes(4).toString("hex")}`;
      writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
      renameSync(tmp, file);
    }
    return readFileSync(file);
  }
  return undefined;
}

function run(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (c) => (c === 0 ? res(out) : rej(new Error(`${cmd} exited ${c}\n${out.slice(-3000)}`))));
  });
}

/** Fetch the circuits the demo uses before anyone is waiting on them (SDK fetches time out quickly). */
async function warmCircuits(log: (s: string) => void) {
  log("checking circuit files (first run downloads them)");
  const manifest = DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>;
  for (const name of ["deposit", "transact_1x1", "transact_1x2", "transact_2x1"])
    for (const kind of ["wasm", "provingKey", "verificationKey"]) await circuitFile(manifest[name][kind]);
}

export interface StackOptions { deployment?: Deployment; keyFile?: string; rpcUrl?: string }
const fromEnv = (): StackOptions => process.env.DEPLOYMENT
  ? { deployment: JSON.parse(readFileSync(process.env.DEPLOYMENT, "utf8")), keyFile: process.env.KEY_FILE, rpcUrl: process.env.RPC_URL }
  : {};

export async function startStack(port = Number(process.env.PORT ?? 8788), log: (s: string) => void = console.log, opts: StackOptions = fromEnv()) {
  await warmCircuits(log);
  const fixed = opts.deployment;
  if (fixed && !opts.keyFile) throw new Error("DEPLOYMENT needs KEY_FILE (the throwaway key that deployed it)");
  const anvilPort = port + 1000;
  const rpcUrl = fixed ? (opts.rpcUrl ?? FORK) : `http://127.0.0.1:${anvilPort}`;
  const children: ChildProcess[] = [];
  if (!fixed) children.push(spawn(bin("ANVIL", "anvil"), ["--fork-url", FORK, "--chain-id", "97", "--port", String(anvilPort), "--silent"], { stdio: "ignore" }));
  const kill = () => children.forEach((c) => c.kill("SIGTERM"));
  process.once("exit", kill);
  try {
    const pub = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl), pollingInterval: 200 });
    for (let i = 0; ; i++) {
      try { await pub.getBlockNumber(); break; } catch (e) { if (i > 100 || (children[0] && children[0].exitCode !== null)) throw e; await new Promise((r) => setTimeout(r, 300)); }
    }
    if ((await pub.getChainId()) !== 97) throw new Error("RPC is not BSC testnet (chain 97)");
    const rpc = (method: string, params: unknown[]) => pub.request({ method, params } as never) as Promise<any>;
    let relayer: Address | ReturnType<typeof privateKeyToAccount>;
    let signer: unknown;
    let addr: Omit<Deployment, "deploymentBlock">;
    let deploymentBlock: number;
    if (fixed) {
      const key = readKey(opts.keyFile!);
      relayer = privateKeyToAccount(key);
      signer = { kind: "privateKey", privateKey: key };
      ({ deploymentBlock, ...addr } = fixed);
      if (!(await pub.getCode({ address: addr.poolAddress }))) throw new Error("No contract at the PoolVault address in the deployment file");
      log(`using the deployment at PoolVault ${addr.poolAddress}`);
    } else {
      const impersonate = async () => {
        const a = toHex(randomBytes(20)) as Address;
        await rpc("anvil_impersonateAccount", [a]);
        await rpc("anvil_setBalance", [a, toHex(parseEther("100"))]);
        return a;
      };
      const deployer = await impersonate();
      relayer = await impersonate();
      signer = { kind: "impersonate", address: deployer };
      log("anvil fork of BSC testnet; deploying Privacy Pools v2");
      ({ deploymentBlock, ...addr } = await deployContracts({ rpcUrl, sender: deployer }));
      log(`deployed: PoolVault ${addr.poolAddress}`);
    }
    const relayerAddress = typeof relayer === "string" ? relayer : relayer.address;

    const asp = await startEvmMockAsp({ rpcUrl, chainId: 97, aspRegistryAddress: addr.aspRegistryAddress,
      entrypointAddress: addr.entrypointAddress, signer: signer as never, forkMode: !fixed,
      log: process.env.DEBUG_STACK ? log : undefined });
    const relayWallet = createWalletClient({ account: relayer, chain: bscTestnet, transport: http(rpcUrl) });
    const vaultAbi = JSON.parse(readFileSync(join(contracts, "out/PoolVault.sol/PoolVault.json"), "utf8")).abi as any[];
    const transactSelectors = vaultAbi.filter((f) => f.type === "function" && f.name === "transact").map((f) => toFunctionSelector(f));
    const cfg: StackConfig = { chainId: 97, base: `http://127.0.0.1:${port}`, relayer: relayerAddress, deploymentBlock, network: fixed ? "testnet" : "fork", ...addr };
    const dist = join(root, "web/dist");

    const body = (req: IncomingMessage) => new Promise<string>((res, rej) => {
      let s = ""; req.on("data", (d) => { s += d; if (s.length > 1_000_000) req.destroy(); }); req.on("end", () => res(s)); req.on("error", rej);
    });
    const send = (res: ServerResponse, code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://x");
        if (process.env.DEBUG_STACK) {
          const t = Date.now();
          if (url.pathname !== "/rpc") log(`> ${req.method} ${url.pathname}`);
          res.on("finish", () => url.pathname !== "/rpc" && log(`< ${url.pathname} ${res.statusCode} ${Date.now() - t}ms`));
        }
        // Refuse other origins and DNS-rebinding hosts.
        const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        if (!hosts.includes(req.headers.host ?? "") || (req.headers.origin && !hosts.includes(new URL(req.headers.origin).host)))
          return send(res, 403, { error: "forbidden" });
        if (url.pathname === "/config") return send(res, 200, cfg);
        if (req.method === "GET" && url.pathname.startsWith("/ipfs/")) {
          const file = await circuitFile(url.pathname.slice(6));
          if (!file) return send(res, 404, { error: "unknown circuit file" });
          res.writeHead(200, { "content-type": "application/octet-stream", "content-length": file.length });
          return res.end(file);
        }
        if (url.pathname.startsWith("/asp/")) {
          const r = await fetch(asp.url.replace(/\/$/, "") + url.pathname.slice(4) + url.search, { method: req.method,
            headers: { "content-type": "application/json" }, body: req.method === "GET" ? undefined : await body(req) });
          res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
          return res.end(Buffer.from(await r.arrayBuffer()));
        }
        if (req.method === "POST") {
          if (!req.headers["content-type"]?.startsWith("application/json")) return send(res, 415, { error: "json only" });
          const data = JSON.parse(await body(req));
          if (url.pathname === "/rpc") {
            if ([data].flat().some((c) => /^(anvil|hardhat|evm|debug|admin|personal)_/.test(String(c.method)))) return send(res, 403, { error: "method not allowed" });
            const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
            res.writeHead(r.status, { "content-type": "application/json" });
            return res.end(await r.text());
          }
          if (url.pathname === "/faucet") {
            if (!/^0x[0-9a-fA-F]{40}$/.test(data.address)) return send(res, 400, { error: "bad address" });
            if (!/^\d{1,22}$/.test(String(data.amount ?? "0"))) return send(res, 400, { error: "bad amount" });
            const want = BigInt(data.amount ?? 0) + parseEther(fixed ? process.env.FAUCET_GAS ?? "0.01" : "1"); // deposit plus gas
            if (!fixed) await rpc("anvil_setBalance", [data.address, toHex(want)]);
            else {
              const have = await pub.getBalance({ address: data.address });
              if (want > parseEther("0.2")) return send(res, 400, { error: "the testnet faucet sends at most 0.2 tBNB: use a lower price" });
              if (want > have) await pub.waitForTransactionReceipt({ hash: await relayWallet.sendTransaction({ to: data.address, value: want - have }) });
            }
            return send(res, 200, { ok: true });
          }
          if (url.pathname === "/approve") { await asp.approveLabel(data.label); return send(res, 200, { ok: true }); }
          // The SDK asks every configured relayer for a quote before proving. This demo relayer charges nothing.
          if (url.pathname === `/relayer/v1/quote/evm/97/transfer`) {
            return send(res, 200, { txCost: "0", gasPrice: "0", feeAmount: "0", feeCommitment: { data: "0x00",
              asset: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", expiration: Date.now() + 600_000, feeAmount: "0", signedRelayerCommitment: "0x00" } });
          }
          // Withdrawals are self-submitted by the host, but the SDK still wants a quote to prepare one.
          if (url.pathname === `/relayer/v1/quote/evm/97/receive`) {
            const amount = String(BigInt(data.amount ?? 0));
            const zero = { asset: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", feeAmount: "0" };
            return send(res, 200, { txCost: "0", gasPrice: "0", feeAmount: "0", amountSent: amount, amountReceived: amount,
              feeCommitment: { ...zero, data: "0x00", expiration: Date.now() + 600_000, signedRelayerCommitment: "0x00",
                recipient: data.recipient ?? data.recipientAddress ?? relayerAddress, amountSent: amount, amountReceived: amount, extraGas: false } });
          }
          if (url.pathname === "/relay") {
            const { to, data: calldata, value } = data.tx ?? {};
            if (String(to).toLowerCase() !== addr.poolAddress.toLowerCase() || !transactSelectors.includes(String(calldata).slice(0, 10) as Hex) || BigInt(value ?? 0) !== 0n)
              return send(res, 400, { error: "relayer only forwards PoolVault.transact with no value" });
            const gas = await pub.estimateGas({ account: relayerAddress, to, data: calldata }); // reverts before spending gas
            const hash = await relayWallet.sendTransaction({ to, data: calldata, gas: (gas * 12n) / 10n });
            const receipt = await pub.waitForTransactionReceipt({ hash });
            if (receipt.status !== "success") return send(res, 500, { error: "transaction reverted" });
            return send(res, 200, { hash });
          }
          return send(res, 404, { error: "not found" });
        }
        let file = join(dist, normalize(url.pathname));
        if (!file.startsWith(dist)) return send(res, 403, { error: "forbidden" });
        if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
        if (!existsSync(file)) return send(res, 404, { error: "not found (run `npm run build` first)" });
        const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
        res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
        res.end(readFileSync(file));
      } catch (e) {
        send(res, 500, { error: String((e as Error).message ?? e).slice(0, 500) });
      }
    });
    await new Promise<void>((r, j) => { server.once("error", j); server.listen(port, "127.0.0.1", r); });
    log(`ready: ${cfg.base}`);
    return { cfg, rpcUrl, async stop() { server.closeAllConnections(); server.close(); await asp.stop(); kill(); } };
  } catch (e) { kill(); throw e; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startStack();
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));
}
