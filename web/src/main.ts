import qrcode from "qrcode-generator";
import { formatEther } from "viem";
import { cashOut, chainLookup, createEvent, newIdentity, openSession, payInvite, poseidon, publicClient, topUp,
  type Identity, type Invite, type Session, type StackConfig } from "./pool.ts";
import { parseTicket, usedKey, verifyTicket, type CommitmentLookup, type DoorList, type Ticket } from "./ticket.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => $<HTMLInputElement>(id);
const load = <T>(k: string): T | undefined => { const v = localStorage.getItem(`doorstub:${k}`); return v ? (JSON.parse(v) as T) : undefined; };
const save = (k: string, v: unknown) => localStorage.setItem(`doorstub:${k}`, JSON.stringify(v));
const el = (tag: string, text = "", cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const b64 = { enc: (v: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(v)))), dec: <T>(s: string) => JSON.parse(decodeURIComponent(escape(atob(s)))) as T };

let cfg: StackConfig | undefined;
let sample: { door: DoorList; commitments: Record<string, string>; tickets: Record<string, Ticket> } | undefined;
const sessions = new Map<string, Promise<Session>>();
/** One identity per role and per deployment, kept in this browser only. */
function session(role: "host" | "guest") {
  const key = `${role}-${cfg!.poolAddress}`;
  let s = sessions.get(key);
  if (!s) {
    const id = load<Identity>(key) ?? newIdentity();
    save(key, id);
    sessions.set(key, (s = openSession(cfg!, id, `doorstub-${key}`)));
  }
  return s;
}

async function busy(statusId: string, button: HTMLElement, job: (say: (s: string) => void) => Promise<void>) {
  const say = (s: string) => ($(statusId).textContent = s);
  (button as HTMLButtonElement).disabled = true;
  try { await job(say); } catch (e) { console.error(e); say(`Failed: ${(e as Error).message.slice(0, 300)}`); }
  finally { (button as HTMLButtonElement).disabled = false; }
}

// ---- tabs
const show = (tab: string) => {
  document.querySelectorAll("section").forEach((s) => s.classList.toggle("on", s.id === tab));
  document.querySelectorAll<HTMLElement>("nav button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  if (tab === "door") describeDoor();
};
document.querySelectorAll<HTMLElement>("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab!)));

// ---- host
interface Event_ { door: DoorList; invites: Invite[]; paid: number[] }
const eventKey = () => `event-${cfg!.poolAddress}`;
function renderEvent() {
  const ev = cfg && load<Event_>(eventKey());
  if (!ev) return;
  $("ev-list").replaceChildren(...ev.invites.map((inv) => {
    const li = el("li");
    const paid = ev.paid.includes(inv.seat);
    const copy = el("button", "Copy invite") as HTMLButtonElement;
    copy.dataset.seat = String(inv.seat);
    copy.onclick = async () => {
      const code = b64.enc(inv);
      document.body.dataset.invite = code;
      await navigator.clipboard?.writeText(code).catch(() => {});
      copy.textContent = "Copied";
    };
    li.append(el("span", `Seat ${inv.seat} · ${formatEther(BigInt(ev.door.price))} tBNB`), paid ? el("span", "PAID", "paid") : copy);
    return li;
  }));
}
$("ev-create").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  say("Creating one payment request per seat");
  const seats = Math.min(20, Math.max(1, Number(field("ev-seats").value) | 0));
  const made = await createEvent(cfg!, await session("host"), field("ev-name").value.trim() || "Event", field("ev-price").value, seats);
  save(eventKey(), { ...made, paid: [] });
  renderEvent();
  say(`${seats} seats issued. The host needs no gas and no registration.`);
});
$("ev-refresh").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const ev = load<Event_>(eventKey())!;
  const host = await session("host");
  say("Scanning the pool for notes addressed to your seats");
  await host.session.discoverNotes({ fromBlock: host.fromBlock });
  const lookup = await host.session.exportAccount();
  const paidSlots = new Set<bigint>(lookup.notes.filter((n: any) => BigInt(n.value) === BigInt(ev.door.price)).map((n: any) => BigInt(n.noteAddressHash)));
  ev.paid = ev.door.seats.filter((s) => paidSlots.has(BigInt(s.noteAddressHash))).map((s) => s.seat);
  save(eventKey(), ev);
  renderEvent();
  say(`${ev.paid.length} of ${ev.door.seats.length} seats paid`);
});
$("ev-cash").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const value = await cashOut(cfg!, await session("host"), load<Event_>(eventKey())!.door, say);
  say(`Withdrew ${formatEther(value)} tBNB to the host wallet. This step is public.`);
});
$("ev-backup").onclick = () => {
  // Losing this data can make received notes unspendable, so the host can export it.
  const data = Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("doorstub")).map((k) => [k, localStorage.getItem(k)]));
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([JSON.stringify(data)])), download: "doorstub-backup.json" });
  a.click();
};

// ---- guest
let paidTx: `0x${string}` | undefined;
const readInvite = () => b64.dec<Invite>(field("g-invite").value.trim());
const noteKey = () => `note-${cfg!.poolAddress}`;
function summarize() {
  try {
    const i = readInvite();
    $("g-summary").textContent = `${i.event}: seat ${i.seat}, ${formatEther(BigInt(i.request.amount))} tBNB`;
  } catch { $("g-summary").textContent = ""; }
  field("g-pay").disabled = !(cfg && field("g-invite").value.trim() && load(noteKey()));
}
field("g-invite").oninput = summarize;
$("g-topup").onclick = (e) => busy("g-status", e.target as HTMLElement, async (say) => {
  const note = await topUp(cfg!, await session("guest"), "0.05", say);
  save(noteKey(), note.commitment);
  say("Shielded balance ready. Top up early: screening comes before spending.");
  summarize();
});
function showTicket(t: Ticket) {
  const text = JSON.stringify(t);
  field("g-ticket").value = text;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  $("g-qr").innerHTML = qr.createSvgTag({ scalable: true });
}
$("g-pay").onclick = (e) => busy("g-status", e.target as HTMLElement, async (say) => {
  const res = await payInvite(cfg!, await session("guest"), readInvite(), load<string>(noteKey())!, say);
  paidTx = res.hash;
  if (res.changeCommitment) save(noteKey(), res.changeCommitment);
  showTicket(res.ticket);
  say("Paid privately. This ticket is your receipt.");
}).then(summarize);
$("g-copy").onclick = () => navigator.clipboard?.writeText(field("g-ticket").value).catch(() => {});
$("g-chain").onclick = async () => {
  if (!paidTx) return;
  const tx = await publicClient(cfg!).getTransaction({ hash: paidTx });
  $("g-public").textContent = `sender   ${tx.from}  (relayer)\nto       ${tx.to}  (PoolVault)\nvalue    ${tx.value}\ncalldata ${tx.input.slice(0, 400)}…\n\nNo guest address, no host address, no amount.`;
};

// ---- door
function doorList(): DoorList | undefined {
  const pasted = field("d-list").value.trim();
  if (pasted) return JSON.parse(pasted) as DoorList;
  return cfg ? load<Event_>(eventKey())?.door : sample?.door;
}
function describeDoor() {
  const d = doorList();
  $("d-event").textContent = d ? `${d.event}: ${d.seats.length} seats at ${formatEther(BigInt(d.price))} tBNB` : "No door list yet. Issue seats on the Host tab.";
}
$("d-check").onclick = async () => {
  const box = $("d-verdict");
  $("d-checks").replaceChildren();
  try {
    const door = doorList();
    if (!door) throw new Error("No door list loaded");
    // With a stack, the lookup is pinned to the deployment this page was configured for.
    if (cfg && door.poolVault.toLowerCase() !== cfg.poolAddress.toLowerCase()) throw new Error("Door list is for another pool");
    const ticket = parseTicket(field("d-ticket").value);
    const lookup: CommitmentLookup = cfg ? chainLookup(cfg) : async (_p, c) => BigInt(sample!.commitments[c.toString()] ?? 0);
    const used = new Set<string>(load<string[]>(`used-${door.poolVault}`) ?? []);
    const v = await verifyTicket(ticket, door, used, await poseidon(), lookup);
    box.textContent = v.ok ? "ADMIT" : "REJECT";
    box.className = `verdict ${v.ok ? "ok" : "bad"}`;
    $("d-checks").replaceChildren(...v.checks.map((c) => el("li", c.ok ? c.name : `${c.name}: ${c.detail}`, c.ok ? "ok" : "bad")));
    if (v.ok) save(`used-${door.poolVault}`, [...used, usedKey(ticket)]);
  } catch (e) {
    box.textContent = "REJECT";
    box.className = "verdict bad";
    $("d-checks").replaceChildren(el("li", (e as Error).message.slice(0, 200), "bad"));
  }
};

// ---- start: live stack if present, otherwise the labelled recorded sample
async function start() {
  try {
    const r = await fetch("/config");
    if (!r.ok) throw 0;
    cfg = (await r.json()) as StackConfig;
    renderEvent();
    summarize();
    show("host");
  } catch {
    sample = await (await fetch("./sample.json")).json();
    $("banner").textContent = "SAMPLE MODE (static page, no backend): the door check runs for real in your browser, but chain lookups replay a table recorded from a local fork run. Run the local stack for the full flow.";
    for (const id of ["ev-create", "ev-refresh", "ev-cash", "ev-backup", "g-topup", "g-pay", "g-copy", "g-chain"]) field(id).disabled = true;
    $("d-samples").replaceChildren(...Object.entries(sample!.tickets).map(([name, t]) => {
      const b = el("button", `Sample: ${name}`);
      b.onclick = () => (field("d-ticket").value = JSON.stringify(t));
      return b;
    }));
    show("door");
  }
  document.body.dataset.ready = "1";
}
start();
