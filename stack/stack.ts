// Local demo stack: anvil fork of BSC testnet (chain 97) + v2 self-deploy + 0xbow mock ASP + relayer + faucet.
// Everything binds to 127.0.0.1. No real funds, no private keys: accounts are impersonated on the fork.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseEther, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import { startEvmMockAsp } from "./mock-asp/evm/startEvmMockAsp.js";
import type { StackConfig } from "../web/src/pool.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contracts = join(process.env.UPSTREAM ?? join(root, "upstream"), "packages/contracts");
const bin = (env: string, name: string) => process.env[env] ?? join(root, "node_modules/.bin", name);
const FORK = process.env.FORK_RPC ?? "https://bsc-testnet-rpc.publicnode.com";

function run(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (c) => (c === 0 ? res(out) : rej(new Error(`${cmd} exited ${c}\n${out.slice(-3000)}`))));
  });
}

export async function startStack(port = Number(process.env.PORT ?? 8788), log: (s: string) => void = console.log) {
  const anvilPort = port + 1000;
  const rpcUrl = `http://127.0.0.1:${anvilPort}`;
  const children: ChildProcess[] = [];
  const anvil = spawn(bin("ANVIL", "anvil"), ["--fork-url", FORK, "--chain-id", "97", "--port", String(anvilPort), "--silent"], { stdio: "ignore" });
  children.push(anvil);
  const kill = () => children.forEach((c) => c.kill("SIGTERM"));
  process.once("exit", kill);
  try {
    const pub = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl), pollingInterval: 200 });
    for (let i = 0; ; i++) {
      try { await pub.getBlockNumber(); break; } catch (e) { if (i > 100 || anvil.exitCode !== null) throw e; await new Promise((r) => setTimeout(r, 300)); }
    }
    const rpc = (method: string, params: unknown[]) => pub.request({ method, params } as never) as Promise<any>;
    const impersonate = async () => {
      const a = toHex(randomBytes(20)) as Address;
      await rpc("anvil_impersonateAccount", [a]);
      await rpc("anvil_setBalance", [a, toHex(parseEther("100"))]);
      return a;
    };
    const deployer = await impersonate();
    const relayer = await impersonate();
    const forkBlock = Number(await pub.getBlockNumber());
    log(`anvil fork of BSC testnet at block ${forkBlock}; deploying Privacy Pools v2`);
    const out = await run(bin("FORGE", "forge"), ["script", "script/DeployDoorstub.s.sol", "--sig", "runDoorstub()",
      "--rpc-url", rpcUrl, "--unlocked", "--sender", deployer, "--broadcast", "--slow"], contracts);
    const at = (name: string) => {
      const m = out.match(new RegExp(`${name} (0x[0-9a-fA-F]{40})`));
      if (!m) throw new Error(`deploy output lacks ${name}\n${out.slice(-2000)}`);
      return m[1] as Address;
    };
    const addr = { poolAddress: at("poolVault"), entrypointAddress: at("entrypoint"), keystoreAddress: at("keystore"), aspRegistryAddress: at("aspRegistry") };
    log(`deployed: PoolVault ${addr.poolAddress}`);

    const asp = await startEvmMockAsp({ rpcUrl, chainId: 97, aspRegistryAddress: addr.aspRegistryAddress,
      entrypointAddress: addr.entrypointAddress, signer: { kind: "impersonate", address: deployer } as never, forkMode: true });
    const relayWallet = createWalletClient({ account: relayer, chain: bscTestnet, transport: http(rpcUrl) });
    const vaultAbi = JSON.parse(readFileSync(join(contracts, "out/PoolVault.sol/PoolVault.json"), "utf8")).abi as any[];
    const transactSelectors = vaultAbi.filter((f) => f.type === "function" && f.name === "transact").map((f) => toFunctionSelector(f));
    const cfg: StackConfig = { chainId: 97, base: `http://127.0.0.1:${port}`, relayer, deploymentBlock: forkBlock, ...addr };
    const dist = join(root, "web/dist");

    const body = (req: IncomingMessage) => new Promise<string>((res, rej) => {
      let s = ""; req.on("data", (d) => { s += d; if (s.length > 1_000_000) req.destroy(); }); req.on("end", () => res(s)); req.on("error", rej);
    });
    const send = (res: ServerResponse, code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://x");
        // Refuse other origins and DNS-rebinding hosts.
        const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        if (!hosts.includes(req.headers.host ?? "") || (req.headers.origin && !hosts.includes(new URL(req.headers.origin).host)))
          return send(res, 403, { error: "forbidden" });
        if (url.pathname === "/config") return send(res, 200, cfg);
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
            await rpc("anvil_setBalance", [data.address, toHex(parseEther("1"))]);
            return send(res, 200, { ok: true });
          }
          if (url.pathname === "/approve") { await asp.approveLabel(data.label); return send(res, 200, { ok: true }); }
          if (url.pathname === "/relay") {
            const { to, data: calldata, value } = data.tx ?? {};
            if (String(to).toLowerCase() !== addr.poolAddress.toLowerCase() || !transactSelectors.includes(String(calldata).slice(0, 10) as Hex) || BigInt(value ?? 0) !== 0n)
              return send(res, 400, { error: "relayer only forwards PoolVault.transact with no value" });
            const gas = await pub.estimateGas({ account: relayer, to, data: calldata }); // reverts before spending gas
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
