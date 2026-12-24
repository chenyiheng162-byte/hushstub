// The walkthrough as data: each step states what happened, what a stranger can see, which v2 feature it uses,
// and runs its own checks on the transaction data. Pure apart from the injected chain reads, so tests run it in Node.
import { commitmentOf, verifyTicket, type DoorList, type Hex, type Poseidon, type Ticket } from "../ticket.ts";
import { appearsIn, aspRootOf, COMMITMENT_LEAF_TAG, decodeDeposit, decodeTransact, keyIsInCode, leanRoot, leavesOf,
  type Groth16Verify, type TxRecord } from "./verify.ts";
import { TXS, type TxName } from "./round.ts";
import vkeys from "./vkeys.json" with { type: "json" };
import deployment from "../../../deployment.chain97.json" with { type: "json" };

export interface Result { name: string; status: "pass" | "fail" | "skip"; detail?: string }
/** Reads of current contract state. Absent or failing reads are reported as skipped, never as passed. */
export interface Chain {
  commitments(c: bigint): Promise<bigint>; spentNullifiers(n: bigint): Promise<bigint>;
  /** Bytecode of the verifier contract the pool uses for this circuit. */
  verifierCode(circuit: string): Promise<string>;
}
export interface Round {
  tx: Record<TxName, TxRecord>; leaves: bigint[]; door: DoorList; ticket: Ticket;
  hash: Poseidon; groth16: Groth16Verify; chain?: Chain;
}
export interface Step {
  id: string; title: string; story: string; seen: string; feature: string; txs: TxName[];
  run(r: Round): Promise<Result[]>;
}

export const check = (name: string, ok: boolean, detail?: string): Result => ({ name, status: ok ? "pass" : "fail", detail });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const vkey = (name: string) => (vkeys as Record<string, unknown>)[name];
const short = (v: bigint | string) => `0x${BigInt(v).toString(16).padStart(64, "0").slice(0, 12)}…`;

export async function read(name: string, call: (() => Promise<boolean>) | undefined): Promise<Result> {
  if (!call) return { name, status: "skip", detail: "no public RPC reachable" };
  try { return check(name, await call()); }
  catch { return { name, status: "skip", detail: "public RPC did not answer" }; }
}

/** A reverted transaction, or one sent to some other contract, proves nothing. */
const landed = (contract: string, address: string, ...records: TxRecord[]) =>
  check(`Succeeded on chain, sent to our ${contract}`, records.every((t) => t.status === "success" && same(t.to, address)));
/** The key ships with the page, so compare it with the one the pool itself verifies against. */
const keyCheck = (r: Round, circuit: string) => read("Verification key is the one in the pool's on-chain verifier contract",
  r.chain && (async () => keyIsInCode(vkey(circuit), await r.chain!.verifierCode(circuit))));

/** The leaves a transaction logged, and whether our own tree over all leaves up to then gives the logged root. */
function treeChecks(r: Round, record: TxRecord, commitments: readonly bigint[]): Result[] {
  const [batch] = leavesOf(deployment.poolAddress, record.logs);
  if (!batch) return [check("Pool logged new state-tree leaves", false)];
  const upTo = [...r.leaves.slice(0, batch.start), ...batch.leaves];
  const mine = commitments.map((c) => BigInt(r.hash([COMMITMENT_LEAF_TAG, c, BigInt(record.timestamp)])));
  return [
    check("Tree leaf = Poseidon(tag, commitment, block time)", mine.every((leaf) => batch.leaves.includes(leaf))),
    check(`Rebuilt the state tree (${upTo.length} leaves): same root the pool logged`, leanRoot(r.hash, upTo) === batch.root,
      `root ${short(batch.root)}`),
  ];
}

/** Was `root` the pool's root after some earlier insertion? */
function isEarlierRoot(r: Round, root: bigint, before: number): boolean {
  for (let n = before; n > 0; n--) if (leanRoot(r.hash, r.leaves.slice(0, n)) === root) return true;
  return false;
}

async function proofChecks(r: Round, record: TxRecord) {
  const t = decodeTransact(record.input);
  return { t, results: [
    landed("PoolVault", deployment.poolAddress, record),
    check(`Zero-knowledge proof verifies here (Groth16, ${t.circuit.replace("transact_", "")} circuit)`,
      await r.groth16(vkey(t.circuit), t.publicSignals, t.proof)),
    await keyCheck(r, t.circuit),
    check("Proof is bound to this processor and these encrypted notes (context hash)", t.context === t.recomputedContext),
    check("Processor is the wallet that sent the transaction", same(t.processor, record.from)),
  ] };
}

export const STEPS: Step[] = [
  {
    id: "seats", title: "The host issues three seats", txs: [],
    story: "Each seat is its own private payment request, sent to one buyer. Nothing goes on chain, so there is no transaction to link.",
    seen: "Nothing.",
    feature: "Payment requests (SDK generatePaymentRequest): the recipient needs no registration and no gas",
    async run(r) {
      const seat = r.door.seats.find((s) => s.seat === r.ticket.seat);
      return [
        check(`Door list has ${r.door.seats.length} seat slots; this ticket's is seat ${r.ticket.seat}`,
          !!seat && BigInt(seat.noteAddressHash) === BigInt(r.ticket.noteAddressHash)),
        check("The seat slot is not written in the payment transaction", !appearsIn(r.tx.payment, r.ticket.noteAddressHash)),
      ];
    },
  },
  {
    id: "join", title: "The buyer joins the Keystore", txs: ["joinPolicy", "joinViewingKey"],
    story: "Once per wallet, in the pool's public key register (the Keystore): a spending policy and a viewing key, so private notes can be spent and found.",
    seen: "The buyer's wallet, and that it registered.",
    feature: "Keystore registration (setAuthPolicy, setViewingKey)",
    async run(r) {
      const txs = [r.tx.joinPolicy, r.tx.joinViewingKey];
      return [
        landed("Keystore", deployment.keystoreAddress, ...txs),
        check("Both came from the same wallet that deposits next", txs.every((t) => same(t.from, r.tx.deposit.from))),
      ];
    },
  },
  {
    id: "deposit", title: "The buyer deposits 0.0005 tBNB", txs: ["deposit"],
    story: "Money enters the shielded pool. This step is public on purpose, so top up early with a round amount. Its zero-knowledge proof (Groth16 is the proof system) shows that the note matches the coins sent.",
    seen: "The buyer's wallet and the amount deposited.",
    feature: "Deposit through the Entrypoint with a proof, an encrypted note and an ASP ciphertext",
    async run(r) {
      const d = decodeDeposit(r.tx.deposit.input);
      return [
        landed("Entrypoint", deployment.entrypointAddress, r.tx.deposit),
        check("Deposit proof verifies here (Groth16)", await r.groth16(vkey("deposit"), d.publicSignals, d.proof)),
        await keyCheck(r, "deposit"),
        check("Proven amount equals the coins sent", d.value === BigInt(r.tx.deposit.value)),
        check("Proof is bound to the encrypted note (context hash)", d.context === d.recomputedContext),
        ...treeChecks(r, r.tx.deposit, [d.commitment]),
      ];
    },
  },
  {
    id: "screen", title: "The screening provider approves the deposit", txs: ["screen"],
    story: "The ASP publishes a new root of approved deposits. Ours is 0xbow's mock: we run it and it approves everything.",
    seen: "A new approval root.",
    feature: "ASPRegistry: private transfers must prove membership in the latest approved set",
    async run(r) {
      return [landed("ASPRegistry", deployment.aspRegistryAddress, r.tx.screen), check("The root published here is the one the payment proof uses",
        aspRootOf(r.tx.screen.input) === decodeTransact(r.tx.payment.input).aspRoot)];
    },
  },
  {
    id: "pay", title: "The buyer pays, privately", txs: ["payment"],
    story: "The browser builds a proof; a relayer sends it. The new note for the host is the receipt, and the receipt is the ticket.",
    seen: "A relayer called the pool. No buyer, host or amount.",
    feature: "Private transfer (PoolVault.transact) with a relayer as processor; note hints for discovery",
    async run(r) {
      const record = r.tx.payment;
      const { t, results } = await proofChecks(r, record);
      const [batch] = leavesOf(deployment.poolAddress, record.logs);
      return [
        ...results,
        check("This ticket's commitment is one of the new notes", t.commitments.includes(commitmentOf(r.hash, r.ticket))),
        ...treeChecks(r, record, t.commitments),
        check("The root the proof spends from is an earlier root of that tree",
          !!batch && isEarlierRoot(r, t.stateRoot, batch.start)),
        check("Sent by someone other than the buyer, with 0 value", !same(record.from, r.tx.deposit.from) && record.value === "0"),
        check("Buyer's address appears nowhere in the transaction", !appearsIn(record, r.tx.deposit.from)),
        check("Host's address appears nowhere in the transaction", !appearsIn(record, r.tx.cashout.from)),
        check("Ticket price appears nowhere in the transaction", !appearsIn(record, r.door.price) && t.amountOut === 0n),
      ];
    },
  },
  {
    id: "door", title: "The door checks the ticket", txs: [],
    story: "The door recomputes the receipt's commitment and asks the pool if it exists. No wallet, no key, no gas.",
    seen: "Nothing: it is a read.",
    feature: "Receipt verification (Poseidon commitment, PoolVault.commitments)",
    async run(r) {
      const chain = r.chain;
      let asked = false;
      const v = await verifyTicket(r.ticket, r.door, new Set(), r.hash, async (_p, c) => {
        if (!chain) throw new Error("offline");
        asked = true;
        return chain.commitments(c);
      }).catch(() => undefined);
      if (v) return v.checks.map((c) => check(c.name, c.ok, c.ok ? undefined : c.detail));
      return [check("Fields hash to the commitment", commitmentOf(r.hash, r.ticket) === BigInt(r.ticket.commitment)),
        { name: "Commitment is on chain", status: "skip", detail: asked ? "public RPC did not answer" : "no public RPC reachable" }];
    },
  },
  {
    id: "cashout", title: "The host cashes out", txs: ["hostPolicy", "hostViewingKey", "cashout"],
    story: "The host registers once, then withdraws the ticket note. Up to five tickets fit in one withdrawal. The commitment stays in the pool, so the door still recognises a ticket after cash-out.",
    seen: "The host's wallet and the amount withdrawn, not which payment it came from.",
    feature: "Withdrawal (PoolVault.transact with amountOut); one nullifier per spent note",
    async run(r) {
      const record = r.tx.cashout;
      const { t, results } = await proofChecks(r, record);
      const paid = decodeTransact(r.tx.payment.input).commitments;
      return [
        ...results,
        check("Withdraws exactly the ticket price", t.amountOut === BigInt(r.door.price)),
        check("Names none of the payment's notes", paid.every((c) => !appearsIn(record, c))),
        await read("The spent note's nullifier is marked spent on chain",
          r.chain && (async () => (await r.chain!.spentNullifiers(t.nullifiers[0])) > 0n)),
      ];
    },
  },
  {
    id: "two", title: "Also on chain: two tickets, one withdrawal", txs: ["twoTickets"],
    story: "From our end-to-end run on the same contracts: the host spends two ticket notes in a single transaction.",
    seen: "The host's wallet and the total.",
    feature: "Multi-note withdrawal (2 in, 2 out circuit)",
    async run(r) {
      const { t, results } = await proofChecks(r, r.tx.twoTickets);
      return [
        ...results,
        check("Two nullifiers spent", t.nullifiers.length === 2),
        check("Withdraws two ticket prices", t.amountOut === 2n * BigInt(r.door.price)),
      ];
    },
  },
];

export interface Cheat { id: string; label: string; run(r: Round): Promise<{ rejected: boolean; why: string }> }
/** Things a visitor can try. Each one must be refused. */
export const CHEATS: Cheat[] = [
  {
    id: "proof", label: "Change one new note inside the payment proof",
    async run(r) {
      const t = decodeTransact(r.tx.payment.input);
      const forged = [...t.publicSignals];
      forged[t.nullifiers.length] = String(BigInt(forged[t.nullifiers.length]) + 1n);
      return { rejected: !(await r.groth16(vkey(t.circuit), forged, t.proof)), why: "the proof no longer verifies" };
    },
  },
  {
    id: "price", label: "Edit the ticket's price",
    run: (r) => door(r, { ...r.ticket, value: String(BigInt(r.ticket.value) + 1n) }),
  },
  {
    id: "rehash", label: "Forge a ticket and recompute every hash",
    async run(r) {
      const fake = { ...r.ticket, label: "12345" };
      return door(r, { ...fake, commitment: String(commitmentOf(r.hash, fake)) });
    },
  },
  {
    id: "twice", label: "Use the same ticket twice",
    run: (r) => door(r, r.ticket, new Set([BigInt(r.ticket.noteAddressHash).toString()])),
  },
];
async function door(r: Round, ticket: Ticket, used = new Set<string>()) {
  const v = await verifyTicket(ticket, r.door, used, r.hash, async (_p: Hex, c) => {
    if (!r.chain) throw new Error("No public RPC reachable, so the door cannot look the payment up");
    return r.chain.commitments(c);
  });
  return { rejected: !v.ok, why: v.reason };
}

export const ALL_TXS = Object.keys(TXS) as TxName[];
