// One-time public deployment to BSC testnet (chain 97), with a throwaway key kept outside this repository.
//   npm run deploy -- keygen ~/.config/hushstub/deployer.key      (prints the address to fund with tBNB)
//   npm run deploy -- send ~/.config/hushstub/deployer.key        (deploys, writes deployment.chain97.json)
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, formatEther, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { deployContracts, readKey } from "../stack/deploy-lib.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [command, keyFile] = process.argv.slice(2);
if (!["keygen", "send"].includes(command) || !keyFile) throw new Error("usage: npm run deploy -- keygen|send <key file outside the repo>");
if (!relative(root, resolve(keyFile)).startsWith("..")) throw new Error("Keep the key file outside the repository");

if (command === "keygen") {
  if (existsSync(keyFile)) throw new Error("Key file already exists");
  mkdirSync(dirname(resolve(keyFile)), { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(keyFile, key, { mode: 0o600 });
  console.log(`address: ${privateKeyToAccount(key).address}`);
} else {
  const rpcUrl = process.env.RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";
  const pub = createPublicClient({ transport: http(rpcUrl) });
  if ((await pub.getChainId()) !== 97) throw new Error("RPC is not BSC testnet (chain 97)");
  const key = readKey(keyFile);
  const { address } = privateKeyToAccount(key);
  const balance = await pub.getBalance({ address });
  if (balance < parseEther("0.02")) throw new Error(`${address} holds ${formatEther(balance)} tBNB; fund it with at least 0.02`);
  const deployment = await deployContracts({ rpcUrl, key });
  writeFileSync(join(root, "deployment.chain97.json"), JSON.stringify(deployment, null, 2) + "\n");
  console.log(deployment);
}
