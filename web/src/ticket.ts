// Pure ticket logic: no keys, no SDK session. Used by the door page and the tests.
export type Hex = `0x${string}`;

export interface Seat { seat: number; noteAddressHash: string }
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

export function parseTicket(text: string): Ticket {
  const t = JSON.parse(text) as Ticket;
  if (!t || t.v !== 1 || !Number.isInteger(t.seat) || !Number.isInteger(t.chainId)) throw new Error("not a Doorstub ticket");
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
  add("Not used yet", !used.has(c.toString()), "Already used: this ticket was scanned before");
  return done();
}

export const usedKey = (t: Ticket): string => BigInt(t.commitment).toString();
export const COMMITMENTS_ABI = [{ name: "commitments", type: "function", stateMutability: "view",
  inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] }] as const;
