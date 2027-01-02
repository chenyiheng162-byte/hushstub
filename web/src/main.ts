import jsQR from "jsqr";
import { chainOf, liveLookup, readPayment, RPCS } from "./live.ts";
import { mountOfficial } from "./official/ui.ts";
import { mountReplay } from "./replay/ui.ts";
import qrcode from "qrcode-generator";
import { formatEther } from "viem";
import { cashOut, chainLookup, createEvent, issueSeat, newIdentity, openSession, payInvite, poseidon, publicClient, topUp,
  type Deposit, type Identity, type Invite, type Session, type StackConfig } from "./pool.ts";
import { atLeast, cashedBySeat, commitmentOf, inviteProblem, isExpired, nodeUnreachable, oneAtATime, parseDoorList, parseTicket, paymentsBySeat, plural, seatCount, seatState, topUpAmount, usedKey, verifyTicket, type CommitmentLookup, type DoorList, type Ticket } from "./ticket.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => $<HTMLInputElement>(id);
/** The chain inside a tab is gone after a reload, so what belongs to it must not outlive the page either. */
let memory: Map<string, string> | undefined;
const load = <T>(k: string): T | undefined => { const v = memory ? memory.get(k) : localStorage.getItem(`hushstub:${k}`); return v ? (JSON.parse(v) as T) : undefined; };
const save = (k: string, v: unknown) => { const text = JSON.stringify(v); if (memory) memory.set(k, text); else localStorage.setItem(`hushstub:${k}`, text); };
const forget = (k: string) => { memory?.delete(k); if (!memory) localStorage.removeItem(`hushstub:${k}`); };
const el = (tag: string, text = "", cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const b64 = { enc: (v: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(v)))), dec: <T>(s: string) => JSON.parse(decodeURIComponent(escape(atob(s)))) as T };

let cfg: StackConfig | undefined;
/** Static page only. `payment` is set when the ticket was bought on the public testnet, so lookups go to the chain. */
let sample: { door: DoorList; commitments?: Record<string, string>; payment?: `0x${string}`; tickets: Record<string, Ticket> } | undefined;
/** Static page only: admissions last until reload, so a returning visitor is not met by "already used". */
let sampleUsed: string[] = [];
const sessions = new Map<string, Promise<Session>>();
/** One identity per role and per deployment, kept in this browser only. */
function session(role: "host" | "guest") {
  const key = `${role}-${cfg!.poolAddress}`;
  let s = sessions.get(key);
  if (!s) {
    const id = load<Identity>(key) ?? newIdentity();
    save(key, id);
    sessions.set(key, (s = openSession(cfg!, id, memory ? undefined : `hushstub-${key}`)));
  }
  return s;
}

/** Buttons that must not run at once: issuing while cashing out, topping up while paying, and so on. */
const GROUPS: Record<string, string[]> = {
  host: ["ev-create", "ev-refresh", "ev-cash", "ev-door", "ev-backup"],
  guest: ["g-topup", "g-pay", "g-copy", "g-chain"],
};
const grouped = oneAtATime();
async function busy(statusId: string, button: HTMLElement, job: (say: (s: string) => void) => Promise<void>, group?: string) {
  const say = (s: string) => ($(statusId).textContent = s);
  const buttons = [...new Set([button as HTMLButtonElement, ...(group ? GROUPS[group].map((id) => field(id)) : [])])];
  const was = buttons.map((b) => b.disabled);
  const ran = await grouped(group ?? statusId, async () => {
    buttons.forEach((b) => (b.disabled = true));
    // What comes back belongs to the invite on screen, so it cannot be swapped while a step runs.
    if (group === "guest") field("g-invite").readOnly = true;
    try { await job(say); } catch (e) { console.error(e); say(`Failed: ${(e as Error).message.slice(0, 300)}`); }
    finally {
      buttons.forEach((b, i) => (b.disabled = was[i]));
      if (group === "guest") field("g-invite").readOnly = false;
    }
  });
  if (!ran) say("One thing at a time: wait for the current step to finish.");
}

/**
 * The guest's money steps, one at a time across every tab of this browser: two tabs would otherwise both
 * deposit, and the second record would replace the first. The tab chain belongs to this page alone.
 */
async function acrossTabs(say: (s: string) => void, job: () => Promise<void>) {
  if (memory || !navigator.locks) return job();
  await navigator.locks.request(`hushstub-guest-${cfg!.poolAddress}`, { ifAvailable: true }, async (lock) =>
    lock ? job() : say("Another tab of this browser is topping up or paying. Nothing was sent from here: wait for it to finish, then try again."));
}

// ---- tabs
const show = (tab: string) => {
  document.querySelectorAll("section").forEach((s) => s.classList.toggle("on", s.id === tab));
  document.querySelectorAll<HTMLElement>("nav button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  $("banner").hidden = tab === "official"; // it describes our own testnet pool
  if (tab === "door") return describeDoor();
  stopCamera();
};
document.querySelectorAll<HTMLElement>("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab!)));

// ---- host
interface Event_ { door: DoorList; invites: Invite[]; paid: Record<number, number>; cashed?: Record<number, number> }
const eventKey = () => `event-${cfg!.poolAddress}`;
// Re-read after each pool operation. Even a same-name event or a reissued seat has a different door list.
function currentEvent(door: DoorList) {
  const ev = load<Event_>(eventKey());
  return ev && JSON.stringify(ev.door) === JSON.stringify(door) ? ev : undefined;
}
const eventChanged = "The event changed in another tab. Check the current seat list.";
/** Only say Copied when the clipboard really took it; otherwise the guest leaves without the code. */
const labels = new WeakMap<HTMLElement, { text: string; timer?: number }>();
function resetCopy(button: HTMLElement) {
  const old = labels.get(button);
  if (!old) return;
  if (old.timer !== undefined) clearTimeout(old.timer);
  button.textContent = old.text;
  labels.delete(button);
}
async function copyText(button: HTMLElement, text: string) {
  resetCopy(button);
  const copy = { text: button.textContent!, timer: undefined as number | undefined };
  labels.set(button, copy);
  try {
    await navigator.clipboard.writeText(text);
    if (labels.get(button) !== copy) return;
    button.textContent = "Copied";
  } catch {
    if (labels.get(button) !== copy) return;
    button.textContent = "Copy failed";
    window.prompt("Copying failed. Select and copy this:", text);
  }
  // A permission prompt can last longer than the feedback itself.
  copy.timer = window.setTimeout(() => resetCopy(button), 3000);
}
const when = (ms: string) => new Date(Number(BigInt(ms))).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
async function refreshPayments(door: DoorList) {
  const host = await session("host");
  await host.session.discoverNotes({ fromBlock: host.fromBlock });
  const account = await host.session.exportAccount();
  const ev = currentEvent(door);
  if (!ev) return;
  ev.paid = atLeast(ev.paid, paymentsBySeat(ev.door, account.notes));
  // This also keeps a note the SDK has not marked spent yet from un-cashing a seat this page already withdrew.
  ev.cashed = atLeast(ev.cashed, cashedBySeat(ev.door, account.notes));
  save(eventKey(), ev);
  return ev;
}
function renderEvent() {
  const ev = cfg && load<Event_>(eventKey());
  if (!ev) return $("ev-list").replaceChildren();
  $("ev-list").replaceChildren(...ev.invites.map((inv, i) => {
    const li = el("li");
    const slot = ev.door.seats[i];
    const count = ev.paid[inv.seat] ?? 0;
    const expired = isExpired(slot.expiresAt);
    let action: HTMLElement;
    if (count) action = el("span", seatState(count, ev.cashed?.[inv.seat] ?? 0), "paid");
    else if (expired) {
      action = el("button", "Expired: issue again");
      action.onclick = () => busy("ev-status", action, async (say) => {
        // Another tab may have replaced the event or this seat since the list was drawn: never write the old one back.
        const ev = load<Event_>(eventKey());
        if (!ev || ev.door.seats[i]?.noteAddressHash !== slot.noteAddressHash) {
          renderEvent();
          return say("The event changed since this list was drawn. The list is up to date now; nothing was issued.");
        }
        say("Checking that the old invite was not paid");
        const checked = await refreshPayments(ev.door);
        if (!checked) { renderEvent(); return say(eventChanged); }
        if (checked.paid[inv.seat]) { renderEvent(); return say("This seat was paid. Its invite was kept."); }
        const next = await issueSeat(cfg!, await session("host"), ev.door, inv.seat);
        const current = currentEvent(ev.door);
        if (!current) { renderEvent(); return say(eventChanged); }
        if (current.paid[inv.seat]) { renderEvent(); return say("This seat was paid. Its invite was kept."); }
        current.door.seats[i] = next.slot;
        current.invites[i] = next.invite;
        save(eventKey(), current);
        renderEvent();
        say(`Seat ${inv.seat} updated. Door devices need the new door list.`);
      }, "host");
    } else {
      action = el("button", "Copy invite");
      action.dataset.seat = String(inv.seat);
      action.onclick = () => {
        const code = b64.enc(inv);
        document.body.dataset.invite = code;
        void copyText(action, code);
      };
    }
    if (memory && !count) {
      const go = el("button", "Open as the guest", "primary");
      go.dataset.guest = String(inv.seat);
      go.onclick = () => {
        if (field("g-invite").readOnly) return void ($("ev-status").textContent = "The guest is in the middle of a step: wait for it to finish.");
        field("g-invite").value = b64.enc(inv); $("g-status").textContent = ""; $("g-public").textContent = ""; summarize(); show("guest");
      };
      const both = el("span", "", "row");
      both.append(action, go);
      action = both;
    }
    const until = slot.expiresAt && !count && !expired ? ` · pay by ${when(slot.expiresAt)}` : "";
    li.append(el("span", `Seat ${inv.seat} · ${formatEther(BigInt(ev.door.price))} tBNB${until}`), action);
    return li;
  }));
}
$("ev-create").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const price = field("ev-price").value.trim();
  if (!/^\d{1,3}(\.\d{1,18})?$/.test(price) || !(Number(price) > 0)) throw new Error("Enter a price above 0 and below 1000 tBNB");
  const seats = seatCount(field("ev-seats").value);
  // The door list and Cash out both cover only the seats of the current event.
  if (load<Event_>(eventKey()) && !window.confirm("Replace the current event? Its invites and tickets will not pass the new door list, and Cash out will no longer cover its seats. Cash out first if any were paid.")) return say("Kept the current event.");
  say("Creating one payment request per seat");
  const made = await createEvent(cfg!, await session("host"), field("ev-name").value.trim() || "Event", price, seats);
  save(eventKey(), { ...made, paid: {}, cashed: {} });
  renderEvent();
  say(`${plural(seats, "seat")} issued. Invites are valid for 7 days. The host needs no gas and no registration.`);
  if (memory) $("ev-list").scrollIntoView({ block: "center", behavior: "smooth" });
}, "host");
$("ev-refresh").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const door = load<Event_>(eventKey())?.door;
  if (!door) throw new Error("Issue seats first");
  say("Scanning the pool for notes addressed to your seats");
  const ev = await refreshPayments(door);
  renderEvent();
  if (!ev) return say(eventChanged);
  const paid = ev.door.seats.filter((s) => ev.paid[s.seat]).length;
  const cashed = ev.door.seats.filter((s) => (ev.cashed?.[s.seat] ?? 0) >= (ev.paid[s.seat] ?? 0) && ev.paid[s.seat]).length;
  say(`${paid} of ${plural(ev.door.seats.length, "seat")} paid${cashed ? `, ${cashed} cashed out` : ""}`);
}, "host");
$("ev-cash").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const ev = load<Event_>(eventKey());
  if (!ev) throw new Error("Issue seats first");
  const { value, count, left, seats, paid } = await cashOut(cfg!, await session("host"), ev.door, say);
  const current = currentEvent(ev.door);
  if (current) {
    // Cash out may be pressed before any "Check payments": a withdrawn seat must not still read as unpaid.
    current.paid = atLeast(current.paid, paid);
    current.cashed ??= {};
    for (const seat of seats) current.cashed[seat] = (current.cashed[seat] ?? 0) + 1;
    save(eventKey(), current);
  }
  renderEvent();
  if (!current) return say(`Withdrew ${formatEther(value)} tBNB from ${count} ticket(s) for the previous event. This step is public. ${eventChanged}`);
  say(`Withdrew ${formatEther(value)} tBNB from ${count} ticket(s) to the host wallet. This step is public.${left ? ` ${left} more paid ticket(s) are still in the pool: press Cash out tickets again.` : ""}`);
}, "host");
$("ev-door").onclick = (e) => {
  const ev = cfg && load<Event_>(eventKey());
  if (!ev) return void ($("ev-status").textContent = "Issue seats first");
  const text = JSON.stringify(ev.door);
  document.body.dataset.doorlist = text;
  void copyText(e.target as HTMLElement, text); // no keys in here, only slots, price and pool
};
$("ev-backup").onclick = () => {
  // Losing this data can make received notes unspendable, so the host can export it. It also holds
  // the in-app private keys in plain text, so nobody downloads it by accident or sends it on.
  if (!confirm("This backup contains your in-app private keys in plain text. Anyone with the file can spend what this browser holds. Keep it private and never send it to anyone. Download it?"))
    return void ($("ev-status").textContent = "Backup not downloaded.");
  const data = Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("hushstub")).map((k) => [k, localStorage.getItem(k)]));
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([JSON.stringify(data)])), download: "hushstub-backup.json" });
  a.click();
};

// ---- guest
/** Payments sent from this page, by seat slot. */
const paidTx = new Map<string, `0x${string}`>();
interface Balance { commitment: string; value: string }
const readInvite = () => {
  let invite: unknown;
  try { invite = b64.dec<Invite>(field("g-invite").value.trim()); }
  catch { throw new Error("That is not an invite. Paste the whole invite code the host sent."); }
  // Chain, pool, token and amount are checked here, before any money moves.
  const problem = inviteProblem(invite, cfg && { chainId: cfg.chainId, poolVault: cfg.poolAddress });
  if (problem) throw new Error(problem);
  return invite as Invite;
};
const noteKey = () => `balance-${cfg!.poolAddress}`;
const balanceOf = () => (cfg ? BigInt(load<Balance>(noteKey())?.value ?? 0) : 0n);
/** A top-up that was sent but not finished. */
const depositKey = () => `deposit-${cfg!.poolAddress}`;
/** Tickets already bought in this browser, by seat slot, so one invite is not paid twice. */
const boughtKey = () => `bought-${cfg!.poolAddress}`;
function summarize() {
  let invite: Invite | undefined, problem = "";
  try { invite = readInvite(); } catch (e) { problem = (e as Error).message; }
  let note = "", canPay = false, price = 0n, bought: Ticket | undefined, expired = false;
  const balance = balanceOf();
  if (invite && cfg) {
    price = BigInt(invite.request.amount);
    const expiresAt = invite.request.expiresAt as string | undefined;
    bought = load<Record<string, Ticket>>(boughtKey())?.[String(invite.request.noteAddressHashes[0])];
    expired = isExpired(expiresAt);
    if (bought) { showTicket(bought); $("g-door").hidden = !memory; note = "already paid from this browser, your ticket is below"; }
    else if (load(`pending-${cfg.poolAddress}-${String(invite.request.noteAddressHashes[0])}`)) {
      canPay = true;
      note = "an earlier payment may have gone through: press Pay privately and the pool is checked first";
    }
    else if (expired) note = "this invite expired, ask the host for a new one";
    else {
      canPay = balance >= price;
      note = `${expiresAt ? `pay by ${when(expiresAt)}, ` : ""}shielded balance ${formatEther(balance)} tBNB` +
        (canPay ? ", enough for this seat" : ", top up first");
    }
  }
  if (!bought) {
    // The ticket, QR and public view belong to an invite; when it goes, they go. A status line
    // saying "Paid" beside junk would be a lie about what is on screen.
    clearTicket();
    if (!invite) $("g-status").textContent = "";
  }
  const pasted = field("g-invite").value.trim();
  $("g-summary").textContent = !invite && pasted ? problem
    : invite ? `${invite.event}: seat ${invite.seat}, ${formatEther(BigInt(invite.request.amount))} tBNB${note ? ` (${note})` : ""}` : "";
  // This page tracks one shielded note. A second top-up would replace the first in its records,
  // so it is off while the balance covers the seat, and warned about when it does not.
  const topup = field("g-topup");
  if (!cfg) { /* static page: the practice-chain offer explains the grey buttons */ }
  else if (load(depositKey())) {
    topup.disabled = false;
    topup.textContent = "Finish your earlier top-up";
  }
  else if (invite && !bought && !expired && balance >= price) {
    topup.disabled = true;
    topup.textContent = "Top up not needed: balance ready";
  } else if (!invite && balance > 0n) {
    topup.disabled = true;
    topup.textContent = `Top up off: ${formatEther(balance)} tBNB already shielded`;
  } else if (invite && (bought || expired)) {
    topup.disabled = true;
    topup.textContent = "Top up into the pool";
  } else {
    topup.disabled = false;
    topup.textContent = invite ? `Top up ${formatEther(topUpAmount(price))} tBNB into the pool` : "Top up into the pool";
  }
  field("g-pay").disabled = !canPay;
}
// A new code starts clean: "Paid" or an error about the last one would read as being about this one.
field("g-invite").oninput = () => { $("g-status").textContent = ""; $("g-public").textContent = ""; summarize(); };
$("g-topup").onclick = (e) => busy("g-status", e.target as HTMLElement, (say) => acrossTabs(say, async () => {
  const finish = async (amount: bigint, earlier?: Deposit) => {
    const note = await topUp(cfg!, await session("guest"), amount, say, (d) => save(depositKey(), d), earlier);
    save(noteKey(), { commitment: note.commitment, value: note.value });
    forget(depositKey());
    say("Shielded balance ready. Top up early: deposits are public, and timing can give you away.");
  };
  // Money may already be in the pool: settle that before looking at anything else.
  const earlier = load<Deposit>(depositKey());
  if (earlier) return finish(BigInt(earlier.value), earlier);
  let price = 10n ** 16n, invite: Invite | undefined;
  if (field("g-invite").value.trim()) {
    invite = readInvite(); // a wrong-pool or damaged invite must not be topped up for
    if (isExpired(invite.request.expiresAt as string | undefined))
      throw new Error("This invite expired. Ask the host for a new one before topping up.");
    price = BigInt(invite.request.amount);
  }
  const balance = balanceOf();
  if (balance > 0n && (!invite || balance >= price))
    throw new Error(`You already have ${formatEther(balance)} tBNB shielded. A second top-up would replace it in this page's records, so it is switched off.`);
  if (balance > 0n && !confirm(`You already have ${formatEther(balance)} tBNB shielded, less than this seat. Topping up again replaces that note in this page's records: the first deposit could no longer be spent from this page. Top up anyway?`))
    return say("Kept your existing shielded balance. Nothing was deposited.");
  await finish(topUpAmount(price));
}), "guest").then(summarize);
function clearTicket() {
  resetCopy($("g-copy"));
  field("g-ticket").value = "";
  $("g-qr").replaceChildren();
  $("g-public").textContent = "";
  $("g-door").hidden = true;
}
function showTicket(t: Ticket) {
  const text = JSON.stringify(t);
  if (field("g-ticket").value !== text) resetCopy($("g-copy"));
  field("g-ticket").value = text;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  $("g-qr").innerHTML = qr.createSvgTag({ scalable: true });
}
$("g-pay").onclick = (e) => busy("g-status", e.target as HTMLElement, (say) => acrossTabs(say, async () => {
  const invite = readInvite();
  const slot = String(invite.request.noteAddressHashes[0]), pendingKey = `pending-${cfg!.poolAddress}-${slot}`;
  const settle = (ticket: Ticket, change?: Balance) => {
    save(noteKey(), change ?? { commitment: "0", value: "0" });
    save(boughtKey(), { ...load<Record<string, Ticket>>(boughtKey()), [slot]: ticket });
    forget(pendingKey);
    showTicket(ticket);
  };
  // Another tab of this browser may have paid this seat after this page last looked.
  const already = load<Record<string, Ticket>>(boughtKey())?.[slot];
  if (already) {
    showTicket(already);
    $("g-door").hidden = !memory;
    return say("This invite was already paid from this browser, so nothing was sent again. This ticket is your receipt.");
  }
  // An earlier attempt may have landed after this page gave up on it: ask the pool before paying again.
  const pending = load<{ ticket: Ticket; change?: Balance }>(pendingKey);
  if (pending && (await chainLookup(cfg!)(cfg!.poolAddress, BigInt(pending.ticket.commitment))) > 0n) {
    settle(pending.ticket, pending.change);
    $("g-door").hidden = !memory;
    return say("Your earlier payment did reach the pool, so nothing was sent again. This ticket is your receipt.");
  }
  if (isExpired(invite.request.expiresAt as string | undefined))
    throw new Error("This invite expired. Ask the host for a new one; nothing was paid.");
  const balance = load<Balance>(noteKey());
  if (!balance || BigInt(balance.value) < BigInt(invite.request.amount))
    throw new Error("Your shielded balance does not cover this seat yet. Top up first; nothing was paid.");
  const res = await payInvite(cfg!, await session("guest"), invite, balance.commitment, say,
    (ticket, change) => save(pendingKey, { ticket, change }));
  if (res.hash) {
    paidTx.set(res.ticket.noteAddressHash, res.hash);
    document.body.dataset.payment = res.hash;
  }
  settle(res.ticket, res.change);
  say(memory ? "Paid privately. This ticket is your receipt: take it to the door." : "Paid privately. This ticket is your receipt.");
  $("g-door").hidden = !memory;
}), "guest").then(summarize);
$("g-door").onclick = () => {
  field("d-ticket").value = field("g-ticket").value;
  clearVerdict();
  const door = show("door");
  if (door) fakes(door);
  else $("d-samples").replaceChildren();
};
$("g-copy").onclick = (e) => {
  const text = field("g-ticket").value;
  if (!text) return void ($("g-status").textContent = "No ticket to copy yet: pay for a seat first.");
  void copyText(e.target as HTMLElement, text);
};
$("g-chain").onclick = (e) => busy("g-public", e.target as HTMLElement, async (say) => {
  const text = field("g-ticket").value, ticket = text ? (JSON.parse(text) as Ticket) : undefined, hash = ticket && paidTx.get(ticket.noteAddressHash);
  if (!ticket || !hash) return void say(text ? "This page does not know the transaction that paid this ticket (it was paid earlier, or the relayer did not report it)." : "Pay for a seat first.");
  say("Reading the transaction…");
  const tx = await publicClient(cfg!).getTransaction({ hash });
  const receipt = await publicClient(cfg!).getTransactionReceipt({ hash });
  const bytes = [tx.input, ...receipt.logs.flatMap((l) => [...l.topics, l.data])].join(" ").toLowerCase();
  const search = (what: string, hex: string) => `${what.padEnd(28)}${bytes.includes(hex.toLowerCase()) ? "FOUND" : "not found"}`;
  const word = (v: string) => BigInt(v).toString(16).padStart(64, "0");
  $("g-public").textContent = [`sender   ${tx.from}  (relayer)`, `to       ${tx.to}  (PoolVault)`, `value    ${tx.value}`, "",
    `Searched in the calldata (${(tx.input.length - 2) / 2} bytes) and ${receipt.logs.length} event logs:`,
    search("guest's wallet address", (await session("guest")).address.slice(2)),
    // Host and guest share this browser only in the demo.
    ...(load(eventKey()) ? [search("host's wallet address", (await session("host")).address.slice(2))] : []),
    search("ticket price", word(ticket.value)), search("ticket's seat slot", word(ticket.noteAddressHash)), search("ticket's label", word(ticket.label)),
    "", `calldata ${tx.input.slice(0, 400)}…`].join("\n");
}, "guest");

// ---- door
function doorList(): DoorList | undefined {
  const pasted = field("d-list").value.trim();
  if (pasted) return parseDoorList(pasted);
  return cfg ? load<Event_>(eventKey())?.door : sample?.door;
}
/** The door list behind the last check, until the verdict is cleared. */
let checkedAgainst: string | undefined;
function describeDoor() {
  let d: DoorList | undefined;
  try { d = doorList(); }
  catch (e) { $("d-event").textContent = (e as Error).message.slice(0, 200); return; }
  // A verdict was given against one door list: once the event was replaced or a seat reissued, it says nothing.
  if (checkedAgainst && JSON.stringify(d) !== checkedAgainst) clearVerdict();
  $("d-event").textContent = d ? `${d.event}: ${plural(d.seats.length, "seat")} at ${formatEther(BigInt(d.price))} ${d.chainId === 56 ? "BNB, real money on the official pool" : "tBNB"}` : "No door list yet. Issue seats on the Host tab.";
  return d;
}
field("d-list").oninput = () => {
  clearVerdict();
  describeDoor();
};
/** Reads a QR code from anything drawable: a saved image or a camera frame. */
function readQr(source: CanvasImageSource, width: number, height: number): string | undefined {
  const scale = Math.min(1, 1000 / Math.max(width, height));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(width * scale), height: Math.round(height * scale) });
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  return jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || undefined;
}
/** Which check the screen is waiting for. Anything that replaces the ticket or list moves it on, so a late answer is dropped. */
let checking = 0;
/**
 * One row per admitted seat, keyed `pool:slot`. Two tabs can both read a localStorage list before either write
 * arrives, so the claim is an IndexedDB `add`, which only one of them can win.
 */
function admissions<T>(job: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("hushstub-door", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("admitted");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("admitted", "readwrite");
      const request = job(tx.objectStore("admitted"));
      tx.oncomplete = () => { open.result.close(); resolve(request.result); };
      tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}
/** False when the seat was already claimed. A browser that refuses IndexedDB is left with the list alone. */
const claim = (seat: string) => admissions((s) => s.add(Date.now(), seat)).then(() => true, (e: DOMException | null) => e?.name !== "ConstraintError");
/** A ticket scanned while another was being checked: it is checked as soon as that one is done. */
let rescan = false;
const clearVerdict = () => {
  checking++;
  checkedAgainst = undefined;
  rescan = false;
  $("d-verdict").textContent = "Waiting";
  $("d-verdict").className = "verdict";
  $("d-checks").replaceChildren();
};
const scanned = (text: string) => {
  field("d-ticket").value = text;
  clearVerdict();
  if (field("d-check").disabled) rescan = true; // a click on a disabled button does nothing
  else $("d-check").click();
};
field("d-file").onchange = async () => {
  const file = field("d-file").files?.[0];
  if (!file) return;
  clearVerdict();
  const image = await createImageBitmap(file).catch(() => undefined);
  const text = image && readQr(image, image.width, image.height);
  field("d-file").value = "";
  if (text) scanned(text);
  else $("d-checks").replaceChildren(el("li", "No QR code found in that image: nothing was checked", "skip"));
};
let camera: MediaStream | undefined;
const video = $<HTMLVideoElement>("d-video");
/** Moves on whenever the camera is put away, so a permission answered late does not switch it on again. */
let cameraTurn = 0, cameraAsked = false;
function stopCamera() {
  cameraTurn++;
  camera?.getTracks().forEach((t) => t.stop());
  camera = undefined;
  video.hidden = true;
  $("d-camera").textContent = "Scan with camera";
}
$("d-camera").onclick = async () => {
  if (camera) return stopCamera();
  if (cameraAsked) return; // a second click must not open a second stream that nothing would stop
  cameraAsked = true;
  const mine = cameraTurn;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    if (mine !== cameraTurn) return void stream.getTracks().forEach((t) => t.stop());
    camera = stream;
  } catch {
    if (mine !== cameraTurn) return;
    clearVerdict(); // no scan happened, so no verdict: this is not a rejected ticket
    return void $("d-checks").replaceChildren(el("li", "No camera available: use an image or paste the ticket. Nothing was checked.", "skip"));
  } finally {
    cameraAsked = false;
  }
  clearVerdict();
  video.srcObject = camera;
  video.hidden = false;
  await video.play();
  $("d-camera").textContent = "Stop camera";
  const tick = () => {
    if (!camera) return;
    const text = video.videoWidth ? readQr(video, video.videoWidth, video.videoHeight) : undefined;
    if (!text) return void setTimeout(tick, 200);
    stopCamera();
    scanned(text);
  };
  tick();
};
$("d-reset").onclick = async () => {
  // Behind a fold and a confirmation: this undoes one-admission-per-seat on this device.
  if (!confirm("Forget every admitted seat on this device? A ticket already let in could then be let in again. Only do this to restart a practice run."))
    return;
  let d: DoorList | undefined;
  try { d = doorList(); } catch { /* a damaged list has no seats to forget */ }
  sampleUsed = [];
  const pool = d && (cfg?.poolAddress ?? d.poolVault); // the key the check stores admissions under
  if (pool) forget(`used-${pool}`);
  if (pool && cfg && !memory) await admissions((s) => s.delete(IDBKeyRange.bound(`${pool}:`, `${pool}:\uffff`))).catch(() => {});
  clearVerdict();
};

field("d-ticket").oninput = clearVerdict;
$("d-check").onclick = async () => {
  const box = $("d-verdict"), button = field("d-check");
  if (button.disabled) return; // one check at a time; a second click must not race the first
  clearVerdict();
  const mine = checking;
  box.textContent = "Checking…";
  let unreachable = false; // the chain did not answer: that says nothing about the ticket
  button.disabled = true;
  button.textContent = "Checking…";
  try {
    const door = doorList();
    if (!door) throw new Error("No door list loaded");
    checkedAgainst = JSON.stringify(door);
    // With a stack, the lookup is pinned to the deployment this page was configured for.
    if (cfg && door.poolVault.toLowerCase() !== cfg.poolAddress.toLowerCase()) throw new Error("Door list is for another pool");
    if (!cfg && sample!.payment && door.chainId !== chainOf(door.poolVault)) throw new Error("Door list names the wrong chain for this pool");
    const ticket = parseTicket(field("d-ticket").value);
    const lookup: CommitmentLookup = cfg ? chainLookup(cfg) : sample!.payment ? liveLookup : async (_p, c) => BigInt(sample!.commitments?.[c.toString()] ?? 0);
    const hash = await poseidon();
    // Ask the chain once, then decide from the used list as it is after the answer.
    let found = 0n;
    const { ok } = await verifyTicket(ticket, door, new Set(), hash, async (pool, c) => {
      try { return (found = await lookup(pool, c)); } catch (e) { unreachable = true; throw e; }
    });
    if (mine !== checking) return;
    // Keyed by this deployment's spelling of the address: a retyped door list must not start an empty used list.
    const pool = cfg?.poolAddress ?? door.poolVault;
    const list = () => cfg ? load<string[]>(`used-${pool}`) ?? [] : sampleUsed;
    const key = usedKey(ticket), seat = `${pool}:${key}`;
    // Only a shared, stored list needs the claim: the sample and the tab chain live in this page alone.
    const shared = !!cfg && !memory;
    const claimed = ok && shared && !list().includes(key) && (await claim(seat));
    if (mine !== checking) return void (claimed && (await admissions((s) => s.delete(seat)))); // nobody was told ADMIT
    const used = list();
    const v = await verifyTicket(ticket, door, new Set(shared && ok && !claimed ? [...used, key] : used), hash, async () => found);
    if (mine !== checking) return;
    box.textContent = v.ok ? "ADMIT" : "REJECT";
    box.className = `verdict ${v.ok ? "ok" : "bad"}`;
    $("d-checks").replaceChildren(...v.checks.map((c) => el("li", c.ok ? c.name : `${c.name}: ${c.detail}`, c.ok ? "ok" : "bad")));
    if (v.ok && cfg) save(`used-${pool}`, [...used, key]);
    else if (v.ok) sampleUsed = [...used, key];
  } catch (e) {
    if (mine !== checking) return;
    box.textContent = unreachable ? "NOT CHECKED" : "REJECT";
    box.className = unreachable ? "verdict unknown" : "verdict bad";
    const why = unreachable ? "Could not ask the chain, so this ticket is neither accepted nor refused. Check the connection and press Check ticket again." : (e as Error).message.slice(0, 200);
    $("d-checks").replaceChildren(el("li", why, unreachable ? "skip" : "bad"));
  } finally {
    button.disabled = false;
    button.textContent = "Check ticket";
    if (rescan) button.click();
  }
};

// ---- static page only: the recorded video and a live read of the public testnet payment
$("sc-video").onerror = () => ($("sc-video").hidden = true);
$("sc-read").onclick = (e) => busy("sc-out", e.target as HTMLElement, async (say) => {
  say("Reading BSC testnet…");
  try {
    say((await (sample?.payment ? readPayment(sample.payment, BigInt(sample.door.price)) : readPayment())).join("\n"));
  } catch (err) {
    console.error(err);
    say(nodeUnreachable(err)
      ? "Could not read it just now: no public BSC testnet node answered. Nothing is wrong with the payment; press Read it from the chain to try again, or open the same transaction on BscScan below."
      : "Could not read that payment from the chain. Press Read it from the chain to try again, or open the same transaction on BscScan below.");
  }
});
/** Host and Guest start a chain in this tab, or show their part of the recording. */
const tabOff = ["ev-create", "ev-refresh", "ev-cash", "ev-door", "ev-backup", "g-topup", "g-pay", "g-copy", "g-chain"];
async function offerTab() {
  const at = await fetch("./chapters.json").then((r) => r.json()).catch(() => ({})) as Partial<Record<"host" | "guest", number>>;
  for (const tab of ["host", "guest"] as const) {
    const note = el("div", "", "step tab-offer"), row = el("div", "", "row"), status = el("p", "", "status");
    status.id = `tab-status-${tab}`;
    const begin = el("button", "Start a practice chain in this tab", "primary") as HTMLButtonElement;
    begin.onclick = () => openTabChain(begin, status.id);
    row.append(begin);
    if (at[tab] !== undefined) {
      const watch = el("button", "Watch this step in the video");
      watch.onclick = () => {
        const v = $<HTMLVideoElement>("sc-video");
        v.currentTime = at[tab]!;
        v.scrollIntoView({ block: "center" });
        void v.play();
      };
      row.append(watch);
    }
    note.append(el("p", "Sell a ticket, buy it and check it yourself, with no wallet and no test coins. This tab copies our pool's contracts from public BSC testnet and runs them privately: the proofs and contract checks are real, the money is not, and nothing is sent to a public chain. Paying downloads about 25 MB of circuits."), row, status);
    $(tab).querySelector(".card")!.prepend(note);
  }
}
/** When the practice chain cannot start, the visitor still has somewhere to go. */
function offerNextSteps(statusId: string) {
  const status = $(statusId), row = el("span", "", "row");
  const watch = el("button", "Watch the video");
  watch.onclick = () => { const v = $<HTMLVideoElement>("sc-video"); v.scrollIntoView({ block: "center" }); void v.play(); };
  const walk = el("button", "Walk through the round instead");
  walk.onclick = () => {
    show("replay");
    Array.from(document.querySelectorAll<HTMLButtonElement>("#replay button")).find((b) => b.textContent === "Walk through the round")?.click();
  };
  row.append(watch, walk);
  status.append(" ", row);
}
async function openTabChain(button: HTMLButtonElement, statusId: string) {
  const all = document.querySelectorAll<HTMLButtonElement>(".tab-offer .primary");
  await busy(statusId, button, async (say) => {
    all.forEach((b) => (b.disabled = true));
    try {
      say("Reading our pool's contracts from public BSC testnet");
      const [{ openTab, publicRpc }, snapshot] = await Promise.all([import("./tab/backend.ts"), fetch("./tab.json").then((r) => r.json())]);
      const tab = await openTab(snapshot, publicRpc(RPCS));
      let size: number;
      try { size = await tab.chain.state.warm(); } catch (e) { tab.close(); throw e; }
      memory = new Map();
      cfg = tab.cfg;
      cfg.warm!(["deposit", "transact_1x2"], () => {}).catch(() => {}); // a head start; a failed file is asked for again when it is needed
      document.querySelectorAll(".tab-offer").forEach((n) => n.remove());
      $("ev-static").hidden = $("g-static").hidden = true;
      for (const id of tabOff) field(id).disabled = false;
      $("ev-backup").hidden = true; // nothing here is worth keeping
      $("d-intro").hidden = true; // it describes the recorded ticket
      $("d-samples").replaceChildren();
      field("d-ticket").value = "";
      clearVerdict();
      $("banner").textContent = `Practice chain in this tab, copied from BSC testnet at block ${snapshot.block.toLocaleString("en-US")} (${Math.round(size / 1024)} KB of contract code). Mock ASP, relayer and faucet run here too. No real money; reloading forgets everything.`;
      document.body.dataset.tab = "1";
      summarize();
      if (statusId.endsWith("host")) $("ev-status").textContent = "Ready. Issue seats to begin.";
      else { show("host"); $("ev-status").textContent = "Ready. Issue seats first, then open one as the guest."; }
    } catch (e) {
      console.error(e);
      say(nodeUnreachable(e) || /no public|rpc/i.test((e as Error).message)
        ? "The practice chain could not start: no public BSC testnet node answered, so this tab cannot copy the pool's contracts. Try again on another network, or:"
        : "The practice chain could not start in this tab. Try again, or:");
      offerNextSteps(statusId);
    } finally { all.forEach((b) => (b.disabled = false)); }
  });
}
/** In the tab chain the fakes are made from the ticket the visitor just bought. */
function fakes(door: DoorList) {
  const real = JSON.parse(field("g-ticket").value) as Ticket, other = door.seats.find((s) => s.seat !== real.seat);
  const made: Record<string, Ticket> = { "Your ticket": real, "Edit the amount": { ...real, value: String(BigInt(real.value) + 1n) },
    ...(other ? { [`Move it to seat ${other.seat}`]: { ...real, seat: other.seat, noteAddressHash: other.noteAddressHash } } : {}) };
  const invented = el("button", "Invent a payment");
  invented.onclick = async () => {
    const t = { ...real, label: "0x1234" };
    // Like the other samples: a check still running for the previous ticket must not answer for this one.
    scanned(JSON.stringify({ ...t, commitment: String(commitmentOf(await poseidon(), t)) }));
  };
  $("d-samples").replaceChildren(...Object.entries(made).map(([name, t]) => {
    const b = el("button", name);
    b.onclick = () => scanned(JSON.stringify(t));
    return b;
  }), invented);
}

mountOfficial($("official"));

// ---- start: live stack if present, otherwise the labelled recorded sample
async function start() {
  try {
    const r = await fetch("/config");
    if (!r.ok) throw 0;
    cfg = (await r.json()) as StackConfig;
    if (cfg.network === "testnet") $("banner").textContent = "Test demo only: BSC testnet, self-deployed (unofficial) Privacy Pools v2, mock ASP, no real funds. The anonymity set is just this demo.";
    renderEvent();
    summarize();
    show("host");
  } catch {
    sample = await fetch("./sample.json").then((r) => (r.ok ? r.json() : undefined)).catch(() => undefined);
    if (!sample) {
      $("banner").textContent = "Test demo, no real money. This page could not load its recorded data, so there is nothing to show yet. Reload the page to try again.";
      return;
    }
    $("banner").textContent = sample!.payment
      ? "Test demo, no real money. This page replays and checks a real round on public BSC testnet; to sell and buy a ticket yourself, open Host and start a practice chain in this tab. Self-deployed (unofficial) Privacy Pools v2, mock ASP."
      : "SAMPLE MODE (static page, no backend): the door check runs for real in your browser, but chain lookups replay a table recorded from a local fork run. Run the local stack for the full flow.";
    if (sample!.payment) $<HTMLAnchorElement>("sc-link").href = `https://testnet.bscscan.com/tx/${sample!.payment}`;
    await offerTab();
    $("ev-static").hidden = $("g-static").hidden = false; // why the buttons below are grey
    for (const id of tabOff) field(id).disabled = true;
    $("try-tab").onclick = () => { show("host"); document.querySelector<HTMLElement>("#host .tab-offer .primary")?.click(); };
    $("d-samples").replaceChildren(...Object.entries(sample!.tickets).map(([name, t]) => {
      const b = el("button", `Sample: ${name}`);
      b.onclick = () => { field("d-ticket").value = JSON.stringify(t); clearVerdict(); };
      return b;
    }));
    field("d-ticket").value = JSON.stringify(sample!.tickets.genuine);
    $("d-intro").hidden = false;
    $("showcase").hidden = false;
    document.querySelector<HTMLElement>('nav button[data-tab="replay"]')!.hidden = false;
    // The replay needs the real testnet ticket; an older fork-recorded sample has none.
    if (sample!.payment) mountReplay($("replay"), sample!.door, sample!.tickets.genuine);
    show(sample!.payment ? "replay" : "door");
  }
  document.body.dataset.ready = "1";
}
start();
