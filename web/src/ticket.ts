// Pure ticket logic: no keys, no SDK session. Used by the door page and the tests.
export type Hex = `0x${string}`;

export interface Seat { seat: number; noteAddressHash: string; expiresAt?: string }
/** Held by the host and door staff only. Never publish it (see README, "Privacy"). */
export interface DoorList {
  v: 1; event: string; chainId: number; poolVault: Hex;
  tokenId: Hex; price: string; seats: Seat[];
}
/** What a guest keeps after paying. It contains no key and no wallet address. */
export interface Ticket {
  v: 1; chainId: number; poolVault: Hex; seat: number;
  noteAddressHash: string; tokenId: Hex; value: string; label: string; commitment: string;
}

export type Poseidon = (inputs: (string | bigint)[]) => string | bigint;
/** Returns PoolVault.commitments(c): the insertion timestamp, 0 if unknown. */
export type CommitmentLookup = (poolVault: Hex, commitment: bigint) => Promise<bigint>;

export interface Check { name: string; ok: boolean; detail: string }
export interface Verdict { ok: boolean; reason: string; checks: Check[] }

const FIELDS = ["noteAddressHash", "tokenId", "value", "label", "commitment"] as const;

/** JSON.parse with a reason a person at the door can act on, not the engine's "Unexpected token". */
export function parseJson<T>(text: string, what: string): T {
  if (!text.trim()) throw new Error(`Paste ${/^[aeiou]/i.test(what) ? "an" : "a"} ${what} first`);
  try { return JSON.parse(text) as T; } catch { throw new Error(`That is not ${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}: it is cut off or not what was shared. Paste the whole text, or scan its QR code`); }
}

const NUM = /^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const isNum = (v: unknown): v is string => typeof v === "string" && NUM.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** The native-coin token id every Hushstub invite and ticket carries. */
export const NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** No seat costs this much; a bigger amount means the code was edited or is not ours. */
const MAX_PRICE = 1000n * 10n ** 18n;

/**
 * Why a pasted invite cannot be paid here, in words, or undefined when it can. Checked before any
 * top-up, so a guest never deposits for the wrong pool, an expired seat or a nonsense amount.
 * `here` is the pool this page is connected to; without it only the shape is checked.
 */
export function inviteProblem(x: unknown, here?: { chainId: number; poolVault: string }): string | undefined {
  const notInvite = "That is not an invite. Paste the whole invite code the host sent.";
  if (!isObject(x) || x.v !== 1 || typeof x.event !== "string" || !x.event ||
    !Number.isInteger(x.seat) || (x.seat as number) < 1 || !Number.isInteger(x.chainId) ||
    typeof x.poolVault !== "string" || !ADDRESS.test(x.poolVault) || !isObject(x.request)) return notInvite;
  const r = x.request;
  if (!isNum(r.amount) || !Array.isArray(r.noteAddressHashes) || !r.noteAddressHashes.length ||
    !r.noteAddressHashes.every(isNum) || typeof r.tokenId !== "string" || !isNum(r.tokenId)) return notInvite;
  if (BigInt(r.amount) === 0n || BigInt(r.amount) >= MAX_PRICE)
    return "That invite asks for an amount no seat costs. Ask the host to send it again.";
  if (r.tokenId.toLowerCase() !== NATIVE_TOKEN)
    return "That invite is not priced in the pool's native coin, so this page cannot pay it.";
  if (r.expiresAt !== undefined && !isNum(r.expiresAt)) return notInvite;
  if (here && (x.chainId !== here.chainId || (x.poolVault as string).toLowerCase() !== here.poolVault.toLowerCase()))
    return "That invite is for another chain or pool. Do not top up for it here; ask the host which page to open.";
  return undefined;
}

/** An invite is pasted by hand, so a code that decodes to something else must be refused, not read. */
export const isInvite = (x: unknown): boolean => inviteProblem(x) === undefined;

export function parseTicket(text: string): Ticket {
  const t = parseJson<unknown>(text, "ticket");
  const damaged = (part: string) => new Error(`That is not a Hushstub ticket: ${part} is missing or damaged. Paste the whole ticket, or scan its QR code`);
  if (!isObject(t) || t.v !== 1) throw damaged("the ticket itself");
  if (!Number.isInteger(t.seat) || (t.seat as number) < 1 || !Number.isInteger(t.chainId) || (t.chainId as number) < 1)
    throw damaged("its seat or chain");
  if (typeof t.poolVault !== "string" || !ADDRESS.test(t.poolVault)) throw damaged("its pool address");
  for (const k of FIELDS) if (!isNum(t[k])) throw damaged(`its ${k}`);
  return t as unknown as Ticket;
}

/** A door list is pasted by hand too: refuse a wrong shape here, not halfway through a check. */
export function parseDoorList(text: string): DoorList {
  const d = parseJson<unknown>(text, "door list");
  const damaged = (part: string) => new Error(`That is not a door list: ${part} is missing or damaged. Paste the whole door list the host sent`);
  if (!isObject(d) || d.v !== 1 || typeof d.event !== "string" || !d.event) throw damaged("the list itself");
  if (!Number.isInteger(d.chainId) || (d.chainId as number) < 1) throw damaged("its chain");
  if (typeof d.poolVault !== "string" || !ADDRESS.test(d.poolVault)) throw damaged("its pool address");
  if (!isNum(d.tokenId) || !isNum(d.price) || BigInt(d.price) === 0n || BigInt(d.price) >= MAX_PRICE) throw damaged("its price");
  if (!Array.isArray(d.seats) || !d.seats.length) throw damaged("its seats");
  for (const s of d.seats) {
    if (!isObject(s) || !Number.isInteger(s.seat) || (s.seat as number) < 1 || !isNum(s.noteAddressHash) ||
      (s.expiresAt !== undefined && !isNum(s.expiresAt))) throw damaged("one of its seats");
  }
  return d as unknown as DoorList;
}

/** True when the chain simply did not answer, as opposed to the ticket or list being wrong. */
export function nodeUnreachable(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /http request failed|failed to fetch|fetch failed|network|timed? ?out|timeout|econn|enotfound|socket|429|502|503|504|no public .*rpc|rpc.*(unavailable|did not answer|not reachable)/i.test(m);
}

/** commitment = H(H(noteAddressHash, tokenId, value, 0), label), as in the v2 receipt docs. */
export function commitmentOf(hash: Poseidon, t: Pick<Ticket, "noteAddressHash" | "tokenId" | "value" | "label">): bigint {
  return BigInt(hash([hash([t.noteAddressHash, t.tokenId, t.value, "0x0"]), t.label]));
}

export async function verifyTicket(
  ticket: Ticket, door: DoorList, used: ReadonlySet<string>, hash: Poseidon, lookup: CommitmentLookup,
): Promise<Verdict> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => (checks.push({ name, ok, detail }), ok);
  const done = (): Verdict => {
    const bad = checks.find((c) => !c.ok);
    return { ok: !bad, reason: bad ? bad.detail : "Paid. Let them in.", checks };
  };
  if (!add("This event's pool", ticket.chainId === door.chainId && ticket.poolVault.toLowerCase() === door.poolVault.toLowerCase(),
    "Ticket points at a different chain or pool")) return done();
  const seat = door.seats.find((s) => s.seat === ticket.seat);
  if (!add("Seat is on the door list", !!seat && BigInt(seat.noteAddressHash) === BigInt(ticket.noteAddressHash),
    "This seat slot was never issued by this event")) return done();
  if (!add("Price and token", BigInt(ticket.value) === BigInt(door.price) && BigInt(ticket.tokenId) === BigInt(door.tokenId),
    "Amount or token does not match the ticket price")) return done();
  const c = commitmentOf(hash, ticket);
  if (!add("Fields hash to the commitment", c === BigInt(ticket.commitment), "Ticket was edited: hash does not match")) return done();
  // The pool address comes from the door list, never from the ticket.
  if (!add("Commitment is on chain", (await lookup(door.poolVault, c)) > 0n, "No such payment in the pool")) return done();
  add("Seat not used yet", !used.has(usedKey(ticket)), "Already used: someone was already admitted on this seat");
  return done();
}

/**
 * One admission per issued seat slot. Keyed by the slot hash, not the commitment: two people can pay the
 * same forwarded invite and get two different commitments. (Not the seat number: that repeats across events.)
 */
export const usedKey = (t: Pick<Ticket, "noteAddressHash">): string => BigInt(t.noteAddressHash).toString();

/** A top-up is the next multiple of 0.05 above the price (0.0005 for test prices under 0.005): enough, and a common-looking amount. */
export function topUpAmount(priceWei: bigint): bigint {
  const step = priceWei < 5_000_000_000_000_000n ? 500_000_000_000_000n : 50_000_000_000_000_000n;
  return (priceWei / step + 1n) * step;
}

/** The SDK refuses to pay a payment request after `expiresAt` (milliseconds since 1970; 7 days by default). */
export const isExpired = (expiresAt: string | undefined, now = Date.now()): boolean =>
  expiresAt !== undefined && BigInt(now) >= BigInt(expiresAt);

/** How many full-price notes landed in each seat slot. More than one means a forwarded invite was paid twice. */
export function paymentsBySeat(door: DoorList, notes: { noteAddressHash: string | bigint; value: string | bigint }[]): Map<number, number> {
  return new Map(door.seats.map((s) => [s.seat,
    notes.filter((n) => BigInt(n.noteAddressHash) === BigInt(s.noteAddressHash) && BigInt(n.value) === BigInt(door.price)).length]));
}
/** How many of each seat's payments the host has already withdrawn (spent or exited notes). */
export function cashedBySeat(door: DoorList, notes: { noteAddressHash: string | bigint; value: string | bigint; status?: unknown }[]): Map<number, number> {
  const gone = notes.filter((n) => /spent|exited/i.test(String(n.status ?? "")));
  return paymentsBySeat(door, gone);
}

/** The host's one-line account of a seat: paid, cashed out, or partly both. */
export function seatState(paid: number, cashed: number): string {
  if (!paid) return "";
  if (cashed >= paid) return paid > 1 ? `CASHED OUT x${paid}` : "CASHED OUT";
  if (cashed > 0) return `PAID x${paid}: ${cashed} cashed out, ${paid - cashed} still in the pool`;
  return paid > 1 ? `PAID x${paid}: admits one, refund the rest` : "PAID";
}

/** Seats are typed by hand: a blank or nonsense count is an error to fix, not a silent 1. */
export function seatCount(text: string): number {
  const n = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("Enter a whole number of seats, from 1 to 20");
  return n;
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Runs one job per key at a time. A second call while the first is running is refused (returns
 * false) instead of racing it: two clicks must not issue, top up or cash out twice.
 */
export function oneAtATime() {
  const held = new Set<string>();
  return async (key: string, job: () => Promise<void>): Promise<boolean> => {
    if (held.has(key)) return false;
    held.add(key);
    try { await job(); return true; } finally { held.delete(key); }
  };
}

export const COMMITMENTS_ABI = [{ name: "commitments", type: "function", stateMutability: "view",
  inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] }] as const;

export interface EventRecord { door: DoorList; paid: Record<number, number>; cashed?: Record<number, number> }

/** What a slow scan or withdrawal learnt, merged into the event stored now. Another tab may have replaced
 *  the event or a seat in the meantime: then this is undefined and the old one must not be written back. */
export function mergeEvent<E extends EventRecord>(stored: E | undefined, learnt: E): E | undefined {
  if (!stored || JSON.stringify(stored.door) !== JSON.stringify(learnt.door)) return undefined;
  // Both counts only grow, so the larger one is the newer one.
  const most = (a: Record<number, number> = {}, b: Record<number, number> = {}) =>
    Object.fromEntries(stored.door.seats.map((s) => [s.seat, Math.max(a[s.seat] ?? 0, b[s.seat] ?? 0)]));
  return { ...stored, paid: most(stored.paid, learnt.paid), cashed: most(stored.cashed, learnt.cashed) };
}
