// Full flow against the local stack: host issues seats, guest pays privately, door verifies, forgeries fail.
import { writeFileSync } from "node:fs";
import { formatEther } from "viem";
import { startStack } from "../stack/stack.ts";
import { cashOut, chainLookup, createEvent, newIdentity, openSession, payInvite, poseidon, publicClient, topUp } from "../web/src/pool.ts";
import { commitmentOf, usedKey, verifyTicket, type Ticket } from "../web/src/ticket.ts";

const T0 = Date.now();
const say = (s: string) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}`);
let failed = 0;
const expect = (name: string, ok: boolean) => { say(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; };

const stack = await startStack(Number(process.env.PORT ?? 8791), say);
try {
  const cfg = stack.cfg;
  const host = await openSession(cfg, newIdentity());
  const guest = await openSession(cfg, newIdentity());
  const { door, invites } = await createEvent(cfg, host, "Friday Solidity Night", "0.01", 3);
  expect("three seats, three different slots", new Set(door.seats.map((s) => s.noteAddressHash)).size === 3);
  const note = await topUp(cfg, guest, "0.05", say);
  const { ticket, hash, changeCommitment } = await payInvite(cfg, guest, invites[1], note.commitment, say);
  expect("change stays in the pool", !!changeCommitment);

  const pub = publicClient(cfg);
  const tx = await pub.getTransaction({ hash });
  expect("public sender is the relayer, not the guest", tx.from.toLowerCase() === cfg.relayer.toLowerCase());
  expect("guest and host addresses are absent from the payment calldata",
    ![guest.address, host.address].some((a) => tx.input.toLowerCase().includes(a.slice(2).toLowerCase())));
  expect("amount is absent from the payment calldata", !tx.input.includes(BigInt(ticket.value).toString(16).padStart(64, "0")));

  // The ticket's lineage label must not be readable from anything public on chain.
  const needle = BigInt(ticket.label).toString(16).padStart(64, "0");
  let seen = 0, leaked = false;
  for (let n = BigInt(cfg.deploymentBlock); n <= (await pub.getBlockNumber()); n++) {
    for (const t of (await pub.getBlock({ blockNumber: n, includeTransactions: true })).transactions) {
      const r = await pub.getTransactionReceipt({ hash: t.hash });
      seen++;
      if ((t.input + r.logs.map((l) => l.topics.join("") + l.data).join("")).toLowerCase().includes(needle)) leaked = true;
    }
  }
  expect(`label is not in any calldata or log (${seen} transactions scanned)`, seen > 0 && !leaked);

  const got = await host.session.discoverNotes({ fromBlock: host.fromBlock });
  expect(`host discovers the payment (${got[0] ? formatEther(BigInt(got[0].value)) : "-"} tBNB)`, got.length === 1 && BigInt(got[0].value) === BigInt(door.price));
  expect("host paid no gas and holds no balance", (await pub.getBalance({ address: host.address })) === 0n);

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

  const out = await cashOut(cfg, host, door, say);
  expect("host cashes the ticket out of the pool", out === BigInt(door.price) && (await pub.getBalance({ address: host.address })) > BigInt(door.price));
  expect("ticket still verifies after the host spends the note (receipt proves payment, not unspent-ness)",
    (await verifyTicket(ticket, door, new Set(), h, look)).ok);

  // Recorded sample for the static (no-backend) door page. Clearly labelled there.
  const ts = await look(cfg.poolAddress, BigInt(ticket.commitment));
  writeFileSync(new URL("../web/public/sample.json", import.meta.url), JSON.stringify({
    note: "Recorded from a local fork of BSC testnet. Chain lookups on the static page replay this table.",
    door, commitments: { [usedKey(ticket)]: ts.toString() },
    tickets: { genuine: ticket, "edited amount": forged["edited amount"], "moved to another seat": forged["moved to another seat"], "rehashed fake": forged["rehashed fake"] },
  }, null, 2));
  say(failed ? `${failed} check(s) FAILED` : "all checks passed");
} finally { await stack.stop(); }
process.exit(failed ? 1 : 0);
