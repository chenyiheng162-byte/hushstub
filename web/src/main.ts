import jsQR from "jsqr";
import { chainOf, liveLookup, readPayment } from "./live.ts";
import { mountOfficial } from "./official/ui.ts";
import { mountReplay } from "./replay/ui.ts";
import qrcode from "qrcode-generator";
import { formatEther } from "viem";
import { cashOut, chainLookup, createEvent, issueSeat, newIdentity, openSession, payInvite, poseidon, publicClient, topUp,
  type Identity, type Invite, type Session, type StackConfig } from "./pool.ts";
import { isExpired, parseTicket, paymentsBySeat, topUpAmount, usedKey, verifyTicket, type CommitmentLookup, type DoorList, type Ticket } from "./ticket.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => $<HTMLInputElement>(id);
const load = <T>(k: string): T | undefined => { const v = localStorage.getItem(`hushstub:${k}`); return v ? (JSON.parse(v) as T) : undefined; };
const save = (k: string, v: unknown) => localStorage.setItem(`hushstub:${k}`, JSON.stringify(v));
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
    sessions.set(key, (s = openSession(cfg!, id, `hushstub-${key}`)));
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
  $("banner").hidden = tab === "official"; // it describes our own testnet pool
  if (tab === "door") describeDoor();
  else stopCamera();
};
document.querySelectorAll<HTMLElement>("nav button").forEach((b) => (b.onclick = () => show(b.dataset.tab!)));

// ---- host
interface Event_ { door: DoorList; invites: Invite[]; paid: Record<number, number> }
const eventKey = () => `event-${cfg!.poolAddress}`;
async function copyText(button: HTMLElement, text: string) {
  await navigator.clipboard?.writeText(text).catch(() => {});
  button.textContent = "Copied";
}
const when = (ms: string) => new Date(Number(BigInt(ms))).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
async function refreshPayments(ev: Event_) {
  const host = await session("host");
  await host.session.discoverNotes({ fromBlock: host.fromBlock });
  const account = await host.session.exportAccount();
  ev.paid = Object.fromEntries(paymentsBySeat(ev.door, account.notes));
  save(eventKey(), ev);
}
function renderEvent() {
  const ev = cfg && load<Event_>(eventKey());
  if (!ev) return;
  $("ev-list").replaceChildren(...ev.invites.map((inv, i) => {
    const li = el("li");
    const slot = ev.door.seats[i];
    const count = ev.paid[inv.seat] ?? 0;
    const expired = isExpired(slot.expiresAt);
    let action: HTMLElement;
    if (count) action = el("span", count > 1 ? `PAID x${count}: admits one, refund the rest` : "PAID", "paid");
    else if (expired) {
      action = el("button", "Expired: issue again");
      action.onclick = () => busy("ev-status", action, async (say) => {
        say("Checking that the old invite was not paid");
        await refreshPayments(ev);
        if (!ev.paid[inv.seat]) {
          const next = await issueSeat(cfg!, await session("host"), ev.door, inv.seat);
          ev.door.seats[i] = next.slot;
          ev.invites[i] = next.invite;
          save(eventKey(), ev);
        }
        renderEvent();
        say(`Seat ${inv.seat} updated. Door devices need the new door list.`);
      });
    } else {
      action = el("button", "Copy invite");
      action.dataset.seat = String(inv.seat);
      action.onclick = () => {
        const code = b64.enc(inv);
        document.body.dataset.invite = code;
        void copyText(action, code);
      };
    }
    const until = slot.expiresAt && !count && !expired ? ` · pay by ${when(slot.expiresAt)}` : "";
    li.append(el("span", `Seat ${inv.seat} · ${formatEther(BigInt(ev.door.price))} tBNB${until}`), action);
    return li;
  }));
}
$("ev-create").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const price = field("ev-price").value.trim();
  if (!/^\d{1,3}(\.\d{1,18})?$/.test(price) || !(Number(price) > 0)) throw new Error("Enter a price above 0 and below 1000 tBNB");
  say("Creating one payment request per seat");
  const seats = Math.min(20, Math.max(1, Number(field("ev-seats").value) | 0));
  const made = await createEvent(cfg!, await session("host"), field("ev-name").value.trim() || "Event", price, seats);
  save(eventKey(), { ...made, paid: {} });
  renderEvent();
  say(`${seats} seats issued. Invites are valid for 7 days. The host needs no gas and no registration.`);
});
$("ev-refresh").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const ev = load<Event_>(eventKey());
  if (!ev) throw new Error("Issue seats first");
  say("Scanning the pool for notes addressed to your seats");
  await refreshPayments(ev);
  renderEvent();
  say(`${ev.door.seats.filter((s) => ev.paid[s.seat]).length} of ${ev.door.seats.length} seats paid`);
});
$("ev-cash").onclick = (e) => busy("ev-status", e.target as HTMLElement, async (say) => {
  const ev = load<Event_>(eventKey());
  if (!ev) throw new Error("Issue seats first");
  const { value, count } = await cashOut(cfg!, await session("host"), ev.door, say);
  say(`Withdrew ${formatEther(value)} tBNB from ${count} ticket(s) to the host wallet. This step is public.`);
});
$("ev-door").onclick = (e) => {
  const ev = cfg && load<Event_>(eventKey());
  if (!ev) return void ($("ev-status").textContent = "Issue seats first");
  const text = JSON.stringify(ev.door);
  document.body.dataset.doorlist = text;
  void copyText(e.target as HTMLElement, text); // no keys in here, only slots, price and pool
};
$("ev-backup").onclick = () => {
  // Losing this data can make received notes unspendable, so the host can export it.
  const data = Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("hushstub")).map((k) => [k, localStorage.getItem(k)]));
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([JSON.stringify(data)])), download: "hushstub-backup.json" });
  a.click();
};

// ---- guest
let paidTx: `0x${string}` | undefined;
interface Balance { commitment: string; value: string }
const readInvite = () => b64.dec<Invite>(field("g-invite").value.trim());
const noteKey = () => `balance-${cfg!.poolAddress}`;
/** Tickets already bought in this browser, by seat slot, so one invite is not paid twice. */
const boughtKey = () => `bought-${cfg!.poolAddress}`;
function summarize() {
  let invite: Invite | undefined;
  try { invite = readInvite(); } catch { /* empty or partial paste */ }
  let note = "", canPay = false, price = 0n;
  if (invite && cfg) {
    price = BigInt(invite.request.amount);
    const expiresAt = invite.request.expiresAt as string | undefined;
    const bought = load<Record<string, Ticket>>(boughtKey())?.[String(invite.request.noteAddressHashes[0])];
    const balance = BigInt(load<Balance>(noteKey())?.value ?? 0);
    if (bought) { showTicket(bought); note = "already paid from this browser, your ticket is below"; }
    else if (isExpired(expiresAt)) note = "this invite expired, ask the host for a new one";
    else {
      canPay = balance >= price;
      note = `${expiresAt ? `pay by ${when(expiresAt)}, ` : ""}shielded balance ${formatEther(balance)} tBNB${canPay ? "" : ", top up first"}`;
    }
  }
  $("g-summary").textContent = invite ? `${invite.event}: seat ${invite.seat}, ${formatEther(BigInt(invite.request.amount))} tBNB (${note})` : "";
  $("g-topup").textContent = `Top up ${formatEther(topUpAmount(price || 10n ** 16n))} tBNB into the pool`;
  field("g-pay").disabled = !canPay;
}
field("g-invite").oninput = summarize;
$("g-topup").onclick = (e) => busy("g-status", e.target as HTMLElement, async (say) => {
  let price = 10n ** 16n;
  try { price = BigInt(readInvite().request.amount); } catch { /* no invite yet */ }
  const note = await topUp(cfg!, await session("guest"), topUpAmount(price), say);
  save(noteKey(), { commitment: note.commitment, value: note.value });
  say("Shielded balance ready. Top up early: deposits are public, and timing can give you away.");
}).then(summarize);
function showTicket(t: Ticket) {
  const text = JSON.stringify(t);
  field("g-ticket").value = text;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  $("g-qr").innerHTML = qr.createSvgTag({ scalable: true });
}
$("g-pay").onclick = (e) => busy("g-status", e.target as HTMLElement, async (say) => {
  const invite = readInvite();
  const res = await payInvite(cfg!, await session("guest"), invite, load<Balance>(noteKey())!.commitment, say);
  paidTx = res.hash;
  document.body.dataset.payment = res.hash;
  save(noteKey(), res.change ?? { commitment: "0", value: "0" });
  save(boughtKey(), { ...load<Record<string, Ticket>>(boughtKey()), [String(invite.request.noteAddressHashes[0])]: res.ticket });
  showTicket(res.ticket);
  say("Paid privately. This ticket is your receipt.");
}).then(summarize);
$("g-copy").onclick = (e) => void copyText(e.target as HTMLElement, field("g-ticket").value);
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
  $("d-event").textContent = d ? `${d.event}: ${d.seats.length} seats at ${formatEther(BigInt(d.price))} ${d.chainId === 56 ? "BNB, real money on the official pool" : "tBNB"}` : "No door list yet. Issue seats on the Host tab.";
}
field("d-list").oninput = () => {
  clearVerdict();
  try { describeDoor(); } catch { $("d-event").textContent = "That is not a door list."; }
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
const clearVerdict = () => {
  $("d-verdict").textContent = "Waiting";
  $("d-verdict").className = "verdict";
  $("d-checks").replaceChildren();
};
const scanned = (text: string) => { field("d-ticket").value = text; $("d-check").click(); };
field("d-file").onchange = async () => {
  const file = field("d-file").files?.[0];
  if (!file) return;
  clearVerdict();
  const image = await createImageBitmap(file).catch(() => undefined);
  const text = image && readQr(image, image.width, image.height);
  field("d-file").value = "";
  if (text) scanned(text);
  else $("d-checks").replaceChildren(el("li", "No QR code found in that image", "bad"));
};
let camera: MediaStream | undefined;
const video = $<HTMLVideoElement>("d-video");
function stopCamera() {
  camera?.getTracks().forEach((t) => t.stop());
  camera = undefined;
  video.hidden = true;
  $("d-camera").textContent = "Scan with camera";
}
$("d-camera").onclick = async () => {
  if (camera) return stopCamera();
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  } catch {
    return void $("d-checks").replaceChildren(el("li", "No camera available: use an image or paste the ticket", "bad"));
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
$("d-reset").onclick = () => {
  const d = doorList();
  sampleUsed = [];
  if (d) localStorage.removeItem(`hushstub:used-${d.poolVault}`);
  clearVerdict();
};

$("d-check").onclick = async () => {
  const box = $("d-verdict");
  $("d-checks").replaceChildren();
  try {
    const door = doorList();
    if (!door) throw new Error("No door list loaded");
    // With a stack, the lookup is pinned to the deployment this page was configured for.
    if (cfg && door.poolVault.toLowerCase() !== cfg.poolAddress.toLowerCase()) throw new Error("Door list is for another pool");
    if (!cfg && sample!.payment && door.chainId !== chainOf(door.poolVault)) throw new Error("Door list names the wrong chain for this pool");
    const ticket = parseTicket(field("d-ticket").value);
    const lookup: CommitmentLookup = cfg ? chainLookup(cfg) : sample!.payment ? liveLookup : async (_p, c) => BigInt(sample!.commitments?.[c.toString()] ?? 0);
    const used = new Set<string>(cfg ? load<string[]>(`used-${door.poolVault}`) ?? [] : sampleUsed);
    const v = await verifyTicket(ticket, door, used, await poseidon(), lookup);
    box.textContent = v.ok ? "ADMIT" : "REJECT";
    box.className = `verdict ${v.ok ? "ok" : "bad"}`;
    $("d-checks").replaceChildren(...v.checks.map((c) => el("li", c.ok ? c.name : `${c.name}: ${c.detail}`, c.ok ? "ok" : "bad")));
    if (v.ok && cfg) save(`used-${door.poolVault}`, [...used, usedKey(ticket)]);
    else if (v.ok) sampleUsed = [...used, usedKey(ticket)];
  } catch (e) {
    box.textContent = "REJECT";
    box.className = "verdict bad";
    $("d-checks").replaceChildren(el("li", (e as Error).message.slice(0, 200), "bad"));
  }
};

// ---- static page only: the recorded video and a live read of the public testnet payment
$("sc-video").onerror = () => ($("sc-video").hidden = true);
$("sc-read").onclick = (e) => busy("sc-out", e.target as HTMLElement, async (say) => {
  say("Reading BSC testnet…");
  say((await (sample?.payment ? readPayment(sample.payment, BigInt(sample.door.price)) : readPayment())).join("\n"));
});
/** Host and Guest need the local stack, so on the static page each points at its part of the recording. */
async function linkChapters() {
  const at = (await (await fetch("./chapters.json")).json()) as Record<"host" | "guest", number>;
  for (const tab of ["host", "guest"] as const) {
    const watch = el("button", "Watch this step in the video", "primary");
    watch.onclick = () => {
      const v = $<HTMLVideoElement>("sc-video");
      v.currentTime = at[tab];
      v.scrollIntoView({ block: "center" });
      void v.play();
    };
    const note = el("div", "", "step");
    note.append(el("p", "This step needs the local stack (two commands after setup, see GitHub), so its buttons are off here."), watch);
    $(tab).querySelector(".card")!.prepend(note);
  }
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
    sample = await (await fetch("./sample.json")).json();
    $("banner").textContent = sample!.payment
      ? "Test demo, no real money. This page replays and checks a real round on public BSC testnet; selling and paying need the local stack. Self-deployed (unofficial) Privacy Pools v2, mock ASP."
      : "SAMPLE MODE (static page, no backend): the door check runs for real in your browser, but chain lookups replay a table recorded from a local fork run. Run the local stack for the full flow.";
    if (sample!.payment) $<HTMLAnchorElement>("sc-link").href = `https://testnet.bscscan.com/tx/${sample!.payment}`;
    await linkChapters().catch(console.error);
    for (const id of ["ev-create", "ev-refresh", "ev-cash", "ev-door", "ev-backup", "g-topup", "g-pay", "g-copy", "g-chain"]) field(id).disabled = true;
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
