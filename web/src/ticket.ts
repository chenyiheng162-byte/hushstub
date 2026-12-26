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

/** An invite is pasted by hand, so a code that decodes to something else must be refused, not read. */
export function isInvite(x: unknown): boolean {
  const i = x as { seat?: unknown; request?: { amount?: unknown; noteAddressHashes?: unknown } } | null;
  const r = i?.request;
  return Number.isInteger(i?.seat) && typeof r?.amount === "string" && /^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(r.amount) &&
    Array.isArray(r.noteAddressHashes) && r.noteAddressHashes.length > 0;
}

export function parseTicket(text: string): Ticket {
  const t = parseJson<Ticket>(text, "ticket");
  if (!t || t.v !== 1 || !Number.isInteger(t.seat) || !Number.isInteger(t.chainId)) throw new Error("not a Hushstub ticket");
  for (const k of FIELDS) if (typeof t[k] !== "string" || !/^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(t[k])) throw new Error(`bad field: ${k}`);
  return t;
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
export const COMMITMENTS_ABI = [{ name: "commitments", type: "function", stateMutability: "view",
  inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] }] as const;
