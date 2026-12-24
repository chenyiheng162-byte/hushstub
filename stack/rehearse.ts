// A local fork funded with a throwaway key, so the fixed-deployment (public testnet) mode runs without any public-chain funds.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, http, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { deployContracts } from "./deploy-lib.ts";
import type { StackOptions } from "./stack.ts";

export async function rehearsal(port: number, say: (s: string) => void): Promise<{ opts: StackOptions; stop: () => void }> {
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil = spawn(process.env.ANVIL ?? new URL("../node_modules/.bin/anvil", import.meta.url).pathname,
    ["--fork-url", process.env.FORK_RPC ?? "https://bsc-testnet-rpc.publicnode.com", "--chain-id", "97", "--port", String(port), "--silent"], { stdio: "ignore" });
  process.once("exit", () => anvil.kill("SIGTERM"));
  const pub = createPublicClient({ transport: http(rpcUrl) });
  for (let i = 0; ; i++) try { await pub.getBlockNumber(); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 300)); }
  const key = generatePrivateKey();
  await pub.request({ method: "anvil_setBalance", params: [privateKeyToAccount(key).address, toHex(parseEther("1"))] } as never);
  const dir = mkdtempSync(join(tmpdir(), "hushstub-"));
  const keyFile = join(dir, "key");
  writeFileSync(keyFile, key, { mode: 0o600 });
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  say("rehearsal: deploying with a signed transaction");
  const deployment = await deployContracts({ rpcUrl, key });
  return { opts: { deployment, keyFile, rpcUrl }, stop: () => anvil.kill("SIGTERM") };
}
