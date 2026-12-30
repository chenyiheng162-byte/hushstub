// The "Official pool" tab: reads 0xbow's mainnet deployment and checks a real payment on it. Nothing is signed or sent.
import { groth16 } from "snarkjs";
import { formatEther } from "viem";
import { fetchTx, soon } from "../chain.ts";
import type { Result } from "../replay/steps.ts";
import type { TxRecord } from "../replay/verify.ts";
import type { Ticket } from "../ticket.ts";
import { mainnet, officialChain } from "./chain.ts";
import { doorChecks, OFFICIAL, OFFICIAL_PAYMENT, paymentChecks, poolChecks, visible } from "./checks.ts";

const SCAN = "https://bscscan.com";
const el = (tag: string, text = "", cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const link = (href: string, text: string) => Object.assign(el("a", text) as HTMLAnchorElement, { href, target: "_blank", rel: "noreferrer" });
const MARK: Record<Result["status"], string> = { pass: "ok", fail: "bad", skip: "skip" };
const show = (list: HTMLElement, results: Result[]) => list.replaceChildren(...results.map((r) =>
  el("li", r.status === "skip" ? `not checked: ${r.name} (${r.detail})` : r.name, MARK[r.status])));

export function mountOfficial(root: HTMLElement) {
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;
  const button = $("of-read") as HTMLButtonElement, status = $("of-status");
  $("of-links").append(...([["Entrypoint", OFFICIAL.entrypoint], ["PoolVault", OFFICIAL.poolVault], ["Keystore", OFFICIAL.keystore],
    ["ASPRegistry", OFFICIAL.aspRegistry]] as const).map(([name, a]) => link(`${SCAN}/address/${a}`, name)));
  $("of-tx").append(link(`${SCAN}/tx/${OFFICIAL_PAYMENT}`, `transfer ${OFFICIAL_PAYMENT.slice(0, 10)}… on BscScan`));
  button.onclick = async () => {
    button.disabled = true;
    delete root.dataset.done;
    status.textContent = "Reading BNB Chain mainnet…";
    // The last read's checks must not stand beside this one, least of all if this one fails.
    ["of-pool", "of-payment", "of-door", "of-seen", "of-now", "of-badge"].forEach((id) => $(id).replaceChildren());
    $("of-badge").className = "badge";
    try {
      const [saved, sample] = await Promise.all(["./official.json", "./sample.json"].map(async (f) => (await fetch(f)).json())) as
        [{ payment: TxRecord }, { tickets: { genuine: Ticket } }];
      const block = await soon(mainnet.getChainId()).then((id) => id === OFFICIAL.chainId ? soon(mainnet.getBlockNumber()) : undefined).catch(() => undefined);
      const chain = block === undefined ? undefined : officialChain;
      const live = chain && await soon(fetchTx(mainnet, OFFICIAL_PAYMENT)).catch(() => undefined);
      const tx = live ?? saved.payment;
      const badge = $("of-badge");
      badge.textContent = live ? "fetched live" : "saved copy: RPC unavailable";
      badge.className = `badge ${live ? "ok" : "skip"}`;
      $("of-seen").replaceChildren(...visible(tx).flatMap(([k, v]) => [el("dt", k), el("dd", v)]));
      const min = chain && await chain.bnb().then((a) => a.minAmount).catch(() => undefined);
      $("of-now").textContent = [block !== undefined && `Block ${block}.`, min !== undefined && `Smallest deposit: ${formatEther(min)} BNB.`].filter(Boolean).join(" ");
      const all = await Promise.all([poolChecks(chain),
        paymentChecks(tx, (k, s, p) => groth16.verify(k as never, s, p as never), chain),
        doorChecks(tx, BigInt(sample.tickets.genuine.commitment), chain)]);
      (["of-pool", "of-payment", "of-door"] as const).forEach((id, i) => show($(id), all[i]));
      const count = (s: Result["status"]) => all.flat().filter((r) => r.status === s).length;
      status.textContent = count("fail") ? `${count("fail")} check(s) failed.`
        : count("skip") ? `${count("pass")} checks passed; ${count("skip")} could not run (no RPC).`
        : `All ${count("pass")} checks passed in your browser.`;
      root.dataset.done = count("fail") ? "fail" : count("skip") ? "partial" : "pass";
      button.textContent = "Read again";
    } catch (e) {
      console.error(e);
      status.textContent = `Failed: ${(e as Error).message.slice(0, 200)}`;
    } finally { button.disabled = false; }
  };
}
