// Full flow against the local stack: host issues seats, guest pays privately, door verifies, forgeries fail.
// REHEARSE=1 runs the public-testnet code path (fixed deployment, real key signing) against a local anvil fork.
// DEPLOYMENT + KEY_FILE run it on chain 97 itself.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, formatEther, http, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { deployContracts } from "../stack/deploy-lib.ts";
import { startStack, type StackOptions } from "../stack/stack.ts";
import { cashOut, chainLookup, createEvent, newIdentity, openSession, payInvite, poseidon, publicClient, topUp } from "../web/src/pool.ts";
import { commitmentOf, usedKey, verifyTicket, type Ticket } from "../web/src/ticket.ts";

// Smaller amounts make a public-testnet run affordable: PRICE=0.001 TOP_UP=0.005
const PRICE = process.env.PRICE ?? "0.01", TOP_UP = parseEther(process.env.TOP_UP ?? "0.05");
const T0 = Date.now();
const say = (s: string) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
let failed = 0;
const expect = (name: string, ok: boolean) => { say(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; };

/** A local fork funded with a throwaway key, so the fixed-deployment mode runs without any public-chain funds. */
async function rehearsal(port: number): Promise<{ opts: StackOptions; stop: () => void }> {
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
  return { opts: { deployment: await deployContracts({ rpcUrl, key }), keyFile, rpcUrl }, stop: () => anvil.kill("SIGTERM") };
}

const port = Number(process.env.PORT ?? 8791);
const rehearse = process.env.REHEARSE ? await rehearsal(port + 2000) : undefined;
const stack = await startStack(port, say, rehearse?.opts);
try {
  const cfg = stack.cfg;
  const host = await openSession(cfg, newIdentity());
  const guest = await openSession(cfg, newIdentity());
  const { door, invites } = await createEvent(cfg, host, "Friday Solidity Night", PRICE, 3);
  expect("three seats, three different slots", new Set(door.seats.map((s) => s.noteAddressHash)).size === 3);
  const note = await topUp(cfg, guest, TOP_UP, say);
  const { ticket, hash, change } = await payInvite(cfg, guest, invites[1], note.commitment, say);
  expect("change stays in the pool", change?.value === String(TOP_UP - parseEther(PRICE)));

  const pub = publicClient(cfg);
  const tx = await pub.getTransaction({ hash });
  expect("public sender is the relayer, not the guest", tx.from.toLowerCase() === cfg.relayer.toLowerCase());
  expect("guest and host addresses are absent from the payment calldata",
    ![guest.address, host.address].some((a) => tx.input.toLowerCase().includes(a.slice(2).toLowerCase())));
  expect("amount is absent from the payment calldata", !tx.input.includes(BigInt(ticket.value).toString(16).padStart(64, "0")));

  // The ticket's lineage label must not be readable from anything public on chain.
  const needle = BigInt(ticket.label).toString(16).padStart(64, "0");
  let seen = 0, leaked = false;
  const head = await pub.getBlockNumber(), first = BigInt(cfg.deploymentBlock);
  const hashes: `0x${string}`[] = [];
  if (head - first < 500n) {
    for (let n = first; n <= head; n++) hashes.push(...(await pub.getBlock({ blockNumber: n })).transactions);
  } else {
    // A public chain: only the transactions that touched our own contracts.
    const address = [cfg.poolAddress, cfg.entrypointAddress, cfg.keystoreAddress, cfg.aspRegistryAddress];
    hashes.push(...new Set((await pub.getLogs({ address, fromBlock: first, toBlock: head })).map((l) => l.transactionHash)));
  }
  for (const h of hashes) {
    const t = await pub.getTransaction({ hash: h });
    const r = await pub.getTransactionReceipt({ hash: h });
    seen++;
    if ((t.input + r.logs.map((l) => l.topics.join("") + l.data).join("")).toLowerCase().includes(needle)) leaked = true;
  }
  expect(`label is not in any calldata or log (${seen} transactions scanned)`, seen > 0 && !leaked);

  const got = await host.session.discoverNotes({ fromBlock: host.fromBlock });
  expect(`host discovers the payment (${got[0] ? formatEther(BigInt(got[0].value)) : "-"} tBNB)`, got.length === 1 && BigInt(got[0].value) === BigInt(door.price));
  expect("host paid no gas and holds no balance", (await pub.getBalance({ address: host.address })) === 0n);
  say(`payment transaction: ${hash}`);

  const h = await poseidon();
  const look = chainLookup(cfg);
  const used = new Set<string>();
  const check = (t: Ticket) => verifyTicket(t, door, used, h, look);
  const good = await check(ticket);
  expect(`genuine ticket admitted (${good.reason})`, good.ok);
  const richer = { ...ticket, value: (BigInt(ticket.value) + 1n).toString() };
  const forged = { "edited amount": richer, "moved to another seat": { ...ticket, seat: 3, noteAddressHash: door.seats[2].noteAddressHash },
    "rehashed fake": { ...ticket, label: "0x1234" as string } };
  forged["rehashed fake"].commitment = String(commitmentOf(h, forged["rehashed fake"]));
  const verdicts: Record<string, string> = {};
  for (const [name, t] of Object.entries(forged)) { const v = await check(t); verdicts[name] = v.reason; expect(`${name} rejected: ${v.reason}`, !v.ok); }
  used.add(usedKey(ticket));
  const again = await check(ticket);
  expect(`second scan rejected: ${again.reason}`, !again.ok);

  // The same invite forwarded to a second person: their payment is real, but the seat admits only one.
  const friend = await openSession(cfg, newIdentity());
  const theirs = await payInvite(cfg, friend, invites[1], (await topUp(cfg, friend, TOP_UP, say)).commitment, say);
  const second = await check(theirs.ticket);
  expect(`second payment on the same seat is turned away: ${second.reason}`, /this seat/.test(second.reason));

  const out = await cashOut(cfg, host, door, say);
  expect("host cashes both tickets out in one withdrawal", out.count === 2 && out.value === 2n * BigInt(door.price)
    && (await pub.getBalance({ address: host.address })) >= out.value);
  expect("ticket still verifies after the host spends the note (receipt proves payment, not unspent-ness)",
    (await verifyTicket(ticket, door, new Set(), h, look)).ok);

  // Recorded sample for the static (no-backend) door page. Clearly labelled there.
  const ts = await look(cfg.poolAddress, BigInt(ticket.commitment));
  if (!rehearse && cfg.network === "fork") writeFileSync(new URL("../web/public/sample.json", import.meta.url), JSON.stringify({
    note: "Recorded from a local fork of BSC testnet. Chain lookups on the static page replay this table.",
    door, commitments: { [usedKey(ticket)]: ts.toString() },
    tickets: { genuine: ticket, "edited amount": forged["edited amount"], "moved to another seat": forged["moved to another seat"], "rehashed fake": forged["rehashed fake"] },
  }, null, 2));
  say(failed ? `${failed} check(s) FAILED` : "all checks passed");
} finally { await stack.stop(); rehearse?.stop(); }
process.exit(failed ? 1 : 0);
