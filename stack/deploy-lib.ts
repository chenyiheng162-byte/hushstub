// Deploys the unofficial v2 copy with the upstream scripts, and reads the throwaway testnet key.
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type Address, type Hex } from "viem";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export interface Deployment {
  poolAddress: Address; entrypointAddress: Address; keystoreAddress: Address; aspRegistryAddress: Address; deploymentBlock: number;
}

/** A 32-byte hex key in a file only its owner can read. It is never printed. */
export function readKey(file: string): Hex {
  if (statSync(file).mode & 0o077) throw new Error(`${file} must not be readable by others (chmod 600)`);
  const key = readFileSync(file, "utf8").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${file} does not hold a private key`);
  return key as Hex;
}

/** `sender`: an account anvil impersonates. `key`: real signing, passed by environment so it stays out of argv. */
export async function deployContracts({ rpcUrl, sender, key }: { rpcUrl: string; sender?: Address; key?: Hex }): Promise<Deployment> {
  const contracts = join(process.env.UPSTREAM ?? join(root, "upstream"), "packages/contracts");
  const forge = process.env.FORGE ?? join(root, "node_modules/.bin/forge");
  const pub = createPublicClient({ transport: http(rpcUrl) });
  const deploymentBlock = Number(await pub.getBlockNumber());
  const args = ["script", "script/DeployDoorstub.s.sol", "--sig", key ? "runWithKey()" : "runDoorstub()",
    "--rpc-url", rpcUrl, ...(key ? [] : ["--unlocked", "--sender", sender!]), "--broadcast", "--slow"];
  const out = await new Promise<string>((res, rej) => {
    const p = spawn(forge, args, { cwd: contracts, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...(key ? { DEPLOYER_KEY: key } : {}) } });
    let text = "";
    p.stdout.on("data", (d) => (text += d));
    p.stderr.on("data", (d) => (text += d));
    p.on("close", (c) => (c === 0 ? res(text) : rej(new Error(`forge exited ${c}\n${text.slice(-3000)}`))));
  });
  const at = (name: string) => {
    const m = out.match(new RegExp(`${name} (0x[0-9a-fA-F]{40})`));
    if (!m) throw new Error(`deploy output lacks ${name}\n${out.slice(-2000)}`);
    return m[1] as Address;
  };
  return { poolAddress: at("poolVault"), entrypointAddress: at("entrypoint"), keystoreAddress: at("keystore"), aspRegistryAddress: at("aspRegistry"), deploymentBlock };
}
