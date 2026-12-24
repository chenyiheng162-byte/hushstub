import { test } from "node:test";
import assert from "node:assert/strict";
import { poseidon } from "../web/src/pool.ts";
import { commitmentOf, parseTicket, usedKey, verifyTicket, type DoorList, type Ticket } from "../web/src/ticket.ts";

const h = await poseidon();
const token = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as const;
const door: DoorList = { v: 1, event: "t", chainId: 97, poolVault: "0x1111111111111111111111111111111111111111",
  tokenId: token, price: "100", seats: [{ seat: 1, noteAddressHash: "11" }, { seat: 2, noteAddressHash: "22" }] };
const base = { v: 1 as const, chainId: 97, poolVault: door.poolVault, seat: 1, noteAddressHash: "11", tokenId: token, value: "100", label: "7" };
const good: Ticket = { ...base, commitment: String(commitmentOf(h, { ...base })) };
const onChain = new Set([BigInt(good.commitment)]);
const lookup = async (_: string, c: bigint) => (onChain.has(c) ? 1n : 0n);
const run = (t: Ticket, used = new Set<string>()) => verifyTicket(t, door, used, h, lookup);

test("genuine ticket passes all checks", async () => {
  const v = await run(good);
  assert.ok(v.ok);
  assert.equal(v.checks.length, 6);
});
const cases: [string, Partial<Ticket>, RegExp][] = [
  ["another pool", { poolVault: "0x2222222222222222222222222222222222222222" }, /pool/],
  ["another chain", { chainId: 56 }, /chain/],
  ["unknown slot", { noteAddressHash: "33" }, /never issued/],
  ["slot of another seat", { seat: 2 }, /never issued/],
  ["wrong amount", { value: "101" }, /price/],
  ["edited label", { label: "8" }, /hash does not match/],
];
for (const [name, patch, reason] of cases)
  test(`rejects ${name}`, async () => {
    const v = await run({ ...good, ...patch });
    assert.equal(v.ok, false);
    assert.match(v.reason, reason);
  });
test("rejects a consistent fake that was never paid", async () => {
  const t = { ...good, label: "9" };
  t.commitment = String(commitmentOf(h, t));
  assert.match((await run(t)).reason, /No such payment/);
});
test("rejects the second scan", async () => {
  assert.match((await run(good, new Set([usedKey(good)]))).reason, /already used|scanned before/i);
});
test("parseTicket refuses junk", () => {
  assert.throws(() => parseTicket("{}"));
  assert.throws(() => parseTicket(JSON.stringify({ ...good, value: "<img>" })));
  assert.deepEqual(parseTicket(JSON.stringify(good)), good);
});
