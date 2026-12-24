// The "Replay" tab: walks a real public-testnet round step by step. Nothing is signed or sent.
import { groth16 } from "snarkjs";
import { createPublicClient, encodeAbiParameters, fallback, http, keccak256, parseAbi, parseAbiParameters } from "viem";
import deployment from "../../../deployment.chain97.json";
import { RPCS } from "../live.ts";
import { poseidon } from "../pool.ts";
import { COMMITMENTS_ABI, type DoorList, type Hex, type Ticket } from "../ticket.ts";
import { ALL_TXS, CHEATS, STEPS, type Result, type Round } from "./steps.ts";
import { TXS, type TxName } from "./round.ts";
import type { TxRecord } from "./verify.ts";

const SCAN = "https://testnet.bscscan.com";
const client = createPublicClient({ transport: fallback(RPCS.map((url) => http(url, { timeout: 8000, retryCount: 1 }))) });
const el = (tag: string, text = "", cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const link = (href: string, text: string) => Object.assign(el("a", text) as HTMLAnchorElement, { href, target: "_blank", rel: "noreferrer" });

/** Free RPCs sometimes hang instead of failing. A visitor waits this long at most, then gets the labelled saved copy. */
const PATIENCE = 12_000;
const soon = <T>(job: Promise<T>) => new Promise<T>((ok, no) => {
  const timer = setTimeout(() => no(new Error("public RPC did not answer in time")), PATIENCE);
  job.then(ok, no).finally(() => clearTimeout(timer));
});

async function fetchTx(hash: Hex): Promise<TxRecord> {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return { hash, from: tx.from, to: tx.to!, value: String(tx.value), input: tx.input, status: receipt.status,
    blockNumber: Number(receipt.blockNumber), timestamp: Number(block.timestamp),
    logs: receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })) };
}

/** Every transaction fresh from a public RPC; the saved copy only where that fails, and the page says which. */
async function load(door: DoorList, ticket: Ticket) {
  const saved = (await (await fetch("./replay.json")).json()) as { records: Record<TxName, TxRecord>; leaves: string[] };
  const onChain = await soon(client.getChainId()).then((id) => id === 97).catch(() => false);
  const recorded = new Set<TxName>();
  const tx = {} as Record<TxName, TxRecord>;
  await Promise.all(ALL_TXS.map(async (name) => {
    const live = onChain ? await soon(fetchTx(TXS[name])).catch(() => undefined) : undefined;
    if (!live) recorded.add(name);
    tx[name] = live ?? saved.records[name];
  }));
  const pool = deployment.poolAddress as Hex;
  const abi = parseAbi([
    "struct Verifier { address addr; bytes4 selector; }",
    "function spentNullifiers(uint256) view returns (uint256)",
    "function depositVerifier() view returns (address)",
    "function verifiers(bytes32) view returns (Verifier)",
  ]);
  const verifierCode = async (circuit: string) => {
    let address: Hex;
    if (circuit === "deposit") address = await client.readContract({ address: pool, abi, functionName: "depositVerifier" });
    else {
      const [n, m] = circuit.replace("transact_", "").split("x").map(BigInt);
      const key = keccak256(encodeAbiParameters(parseAbiParameters("uint256, uint256"), [n, m]));
      address = (await client.readContract({ address: pool, abi, functionName: "verifiers", args: [key] })).addr;
    }
    return (await client.getCode({ address })) ?? "0x";
  };
  const round: Round = {
    tx, door, ticket, leaves: saved.leaves.map(BigInt), hash: await poseidon(),
    groth16: (vkey, signals, proof) => groth16.verify(vkey as never, signals, proof as never),
    chain: onChain ? {
      commitments: (c) => soon(client.readContract({ address: pool, abi: COMMITMENTS_ABI, functionName: "commitments", args: [c] })),
      spentNullifiers: (n) => soon(client.readContract({ address: pool, abi, functionName: "spentNullifiers", args: [n] })),
      verifierCode: (circuit) => soon(verifierCode(circuit)),
    } : undefined,
  };
  return { round, recorded };
}

/** Which v2 features the round used, each with the step that shows it, and the contracts behind them. */
function featureIndex() {
  const box = el("details", "", "card features");
  const list = el("ul");
  STEPS.forEach((s, i) => {
    const li = el("li", `${s.feature}: `);
    li.append(Object.assign(el("a", `step ${i + 1}`) as HTMLAnchorElement, { href: `#step-${s.id}` }));
    list.append(li);
  });
  const contracts = el("p", "Our unofficial copies on BSC testnet: ", "hint");
  for (const [name, address] of [["PoolVault", deployment.poolAddress], ["Entrypoint", deployment.entrypointAddress],
    ["Keystore", deployment.keystoreAddress], ["ASPRegistry", deployment.aspRegistryAddress]])
    contracts.append(link(`${SCAN}/address/${address}`, name), " ");
  box.append(el("summary", "Privacy Pools v2 features used, and where to see each"), list, contracts);
  return box;
}

const MARK: Record<Result["status"], string> = { pass: "ok", fail: "bad", skip: "skip" };

export function mountReplay(root: HTMLElement, door: DoorList, ticket: Ticket) {
  const status = el("span", "", "status");
  const start = el("button", "Walk through the round", "primary") as HTMLButtonElement;
  const next = el("button", "Next step", "primary") as HTMLButtonElement;
  const all = el("button", "Run all steps") as HTMLButtonElement;
  next.hidden = all.hidden = true;
  const controls = el("div", "", "row controls");
  controls.append(start, next, all, status);
  const list = el("ol", "", "replay");
  const cards = STEPS.map((step) => {
    const li = el("li", "", "card todo");
    li.id = `step-${step.id}`;
    const links = el("p", "", "txs");
    links.append(...step.txs.map((n) => link(`${SCAN}/tx/${TXS[n]}`, `${n} ${TXS[n].slice(0, 10)}… on BscScan`)));
    if (!step.txs.length) links.append(link(`${SCAN}/address/${deployment.poolAddress}#readProxyContract`, "PoolVault on BscScan"));
    const badge = el("span", "", "badge");
    const h = el("h2", step.title);
    h.append(badge);
    const checks = el("ul", "", "checks");
    li.append(h, el("p", step.story), el("p", `A stranger sees: ${step.seen}`, "hint"),
      el("p", `v2 feature: ${step.feature}`, "feature"), links, checks);
    list.append(li);
    return { li, checks, badge };
  });
  const cheats = el("div", "", "card");
  cheats.id = "cheats";
  cheats.hidden = true;
  const verdict = el("p", "Pick one.", "status");
  const buttons = el("div", "", "row");
  cheats.append(el("h2", "Now try to cheat"), buttons, verdict);
  // The button comes before the fine print, so a phone shows it on the first screen.
  root.querySelector("#replay-bounds")!.before(controls);
  root.append(featureIndex(), list, cheats);

  let loaded: Awaited<ReturnType<typeof load>> | undefined;
  let at = 0, busy = false;
  async function advance(follow = true) {
    const step = STEPS[at], card = cards[at];
    if (!step || !loaded) return;
    at++;
    card.li.classList.remove("todo");
    card.checks.replaceChildren(el("li", "checking…"));
    if (step.txs.length) {
      const old = step.txs.some((n) => loaded!.recorded.has(n));
      card.badge.textContent = old ? "saved copy: RPC unavailable" : "fetched live";
      card.badge.className = `badge ${old ? "skip" : "ok"}`;
    }
    let results: Result[];
    try { results = await step.run(loaded.round); }
    catch (e) { results = [{ name: (e as Error).message.slice(0, 200), status: "fail" }]; }
    card.checks.replaceChildren(...results.map((r) => el("li",
      r.status === "skip" ? `not checked: ${r.name} (${r.detail})` : r.detail ? `${r.name}: ${r.detail}` : r.name, MARK[r.status])));
    card.li.dataset.result = results.some((r) => r.status === "fail") ? "fail" : results.some((r) => r.status === "skip") ? "skip" : "pass";
    // After the checks are in: they make the card taller, and they are what the visitor came to read.
    if (follow) card.li.scrollIntoView({ block: "start", behavior: "smooth" });
    if (at === STEPS.length) {
      next.hidden = all.hidden = true;
      cheats.hidden = false;
      const failed = list.querySelectorAll('[data-result="fail"]').length;
      const skipped = list.querySelectorAll('[data-result="skip"]').length;
      status.textContent = failed ? `${failed} step(s) failed a check.`
        : skipped ? `Round replayed; ${skipped} step(s) have a check that could not run (no RPC).`
        : "Round replayed: every check passed in your browser.";
      status.append(" ", Object.assign(el("a", "Now try to cheat") as HTMLAnchorElement, { href: "#cheats" }));
      root.dataset.done = failed ? "fail" : skipped ? "partial" : "pass";
    } else status.textContent = `Step ${at} of ${STEPS.length}`;
  }
  async function guard(job: () => Promise<void>) {
    if (busy) return;
    busy = true;
    next.disabled = all.disabled = start.disabled = true;
    try { await job(); }
    catch (e) { console.error(e); status.textContent = `Failed: ${(e as Error).message.slice(0, 200)}`; }
    finally { busy = false; next.disabled = all.disabled = start.disabled = false; }
  }
  start.onclick = () => guard(async () => {
    status.textContent = "Fetching the transactions from a public BSC testnet RPC…";
    loaded = await load(door, ticket);
    buttons.replaceChildren(...CHEATS.map((c) => {
      const b = el("button", c.label) as HTMLButtonElement;
      b.dataset.cheat = c.id;
      b.onclick = () => guard(async () => {
        try {
          const r = await c.run(loaded!.round);
          verdict.textContent = r.rejected ? `REJECT: ${r.why}` : "ACCEPTED: this should not happen";
          verdict.dataset.verdict = r.rejected ? "rejected" : "accepted";
        } catch (e) {
          verdict.textContent = `Not checked: ${(e as Error).message.slice(0, 200)}`;
          verdict.dataset.verdict = "unchecked";
        }
      });
      return b;
    }));
    start.hidden = true;
    next.hidden = all.hidden = false;
    await advance();
  });
  next.onclick = () => guard(advance);
  all.onclick = () => guard(async () => { while (at < STEPS.length) await advance(false); });
}
