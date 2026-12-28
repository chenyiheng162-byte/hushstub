import { test } from "node:test";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import qrcode from "qrcode-generator";
import { poseidon } from "../web/src/pool.ts";
import { atLeast, cashedBySeat, commitmentOf, inviteProblem, isExpired, nodeUnreachable, oneAtATime, parseDoorList, parseTicket, isInvite, paymentsBySeat, plural, seatCount, seatState, topUpAmount, usedKey, verifyTicket, type DoorList, type Ticket } from "../web/src/ticket.ts";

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
test("rejects a real payment made in another token", async () => {
  // Same seat slot and amount, a consistent hash and on chain: only the token tells it apart.
  const other = { ...base, tokenId: "0x2222222222222222222222222222222222222222" as const };
  const t: Ticket = { ...other, commitment: String(commitmentOf(h, other)) };
  const v = await verifyTicket(t, door, new Set(), h, async () => 1n);
  assert.equal(v.ok, false);
  assert.match(v.reason, /token does not match/);
});
test("parseTicket refuses junk", () => {
  assert.throws(() => parseTicket("{}"));
  assert.throws(() => parseTicket(JSON.stringify({ ...good, value: "<img>" })));
  assert.deepEqual(parseTicket(JSON.stringify(good)), good);
});

test("admits one person per seat when a forwarded invite is paid twice", async () => {
  const friend: Ticket = { ...base, label: "8", commitment: String(commitmentOf(h, { ...base, label: "8" })) };
  onChain.add(BigInt(friend.commitment));
  assert.ok((await run(friend)).ok, "a second payment is a real receipt on its own");
  assert.match((await run(friend, new Set([usedKey(good)]))).reason, /already admitted on this seat/);
});
test("counts payments per seat, ignoring other amounts", () => {
  const paid = paymentsBySeat(door, [{ noteAddressHash: "11", value: "100" }, { noteAddressHash: "11", value: 100n },
    { noteAddressHash: "22", value: "99" }]);
  assert.deepEqual([...paid], [[1, 2], [2, 0]]);
});
test("a scan that finishes late does not take back a payment already seen", () => {
  const newer = atLeast({ 1: 0, 2: 0 }, paymentsBySeat(door, [{ noteAddressHash: "11", value: "100" }]));
  assert.deepEqual(atLeast(newer, paymentsBySeat(door, [])), { 1: 1, 2: 0 });
  assert.deepEqual(atLeast(undefined, paymentsBySeat(door, [{ noteAddressHash: "22", value: "100" }])), { 1: 0, 2: 1 });
});
test("top-up is always above the price", () => {
  const e16 = 10n ** 16n;
  assert.equal(topUpAmount(e16), 5n * e16);
  assert.equal(topUpAmount(5n * e16), 10n * e16);
  assert.equal(topUpAmount(10n * e16), 15n * e16);
  const e14 = 10n ** 14n;
  assert.equal(topUpAmount(2n * e14), 5n * e14); // the public-testnet recording: 0.0002 from 0.0005
  assert.equal(topUpAmount(5n * e14), 10n * e14);
});
test("an invite expires at its deadline", () => {
  assert.equal(isExpired("0x3e8", 999), false);
  assert.equal(isExpired("0x3e8", 1000), true);
  assert.equal(isExpired(undefined, 1000), false);
});
test("a full-size ticket QR code can be read back", () => {
  const big = "0x" + "f".repeat(64);
  const text = JSON.stringify({ ...good, noteAddressHash: big, label: big, commitment: big, poolVault: big.slice(0, 42) });
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), cell = 4, size = (n + 8) * cell;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < n * cell; y++)
    for (let x = 0; x < n * cell; x++)
      if (qr.isDark(Math.floor(y / cell), Math.floor(x / cell))) px.fill(0, ((y + 4 * cell) * size + x + 4 * cell) * 4, ((y + 4 * cell) * size + x + 4 * cell) * 4 + 3);
  assert.equal(jsQR(px, size, size)?.data, text);
});

test("junk at the door is explained in words, not as an engine error", () => {
  for (const [text, want] of [["hello", /not a ticket/], ["", /Paste a ticket first/], ["   ", /Paste a ticket first/], ['{"v":1', /not a ticket/]] as const) {
    assert.throws(() => parseTicket(text), (e: Error) => want.test(e.message) && !/JSON|Unexpected/.test(e.message), JSON.stringify(text));
  }
  assert.throws(() => parseTicket("{}"), /not a Hushstub ticket/);
});

test("a pasted code that decodes to something else is not read as an invite", () => {
  const good = { v: 1, event: "E", seat: 1, chainId: 97, poolVault: door.poolVault,
    request: { amount: "0x2386f26fc10000", noteAddressHashes: ["11"], tokenId: token } };
  assert.equal(isInvite(good), true);
  for (const bad of [null, 1, "x", [], {}, { seat: 1 }, { seat: 1, request: {} },
    { ...good, request: { ...good.request, amount: "lots" } },
    { ...good, request: { ...good.request, noteAddressHashes: [] } },
    { ...good, request: { ...good.request, noteAddressHashes: ["junk"] } },
    { ...good, poolVault: undefined }, { ...good, chainId: "97" }, { ...good, seat: 0 }]) {
    assert.equal(isInvite(bad), false, JSON.stringify(bad));
  }
});

test("an invite for the wrong pool, chain, token or amount is refused before any top-up", () => {
  const good = { v: 1, event: "E", seat: 1, chainId: 97, poolVault: door.poolVault,
    request: { amount: "100", noteAddressHashes: ["11"], tokenId: token, expiresAt: "9999999999999" } };
  const here = { chainId: 97, poolVault: door.poolVault };
  assert.equal(inviteProblem(good, here), undefined);
  assert.match(inviteProblem({ ...good, chainId: 56 }, here)!, /another chain or pool/);
  assert.match(inviteProblem({ ...good, poolVault: "0x2222222222222222222222222222222222222222" }, here)!, /another chain or pool/);
  assert.match(inviteProblem({ ...good, request: { ...good.request, amount: "0" } }, here)!, /amount no seat costs/);
  assert.match(inviteProblem({ ...good, request: { ...good.request, amount: String(2000n * 10n ** 18n) } }, here)!, /amount no seat costs/);
  assert.match(inviteProblem({ ...good, request: { ...good.request, tokenId: "0x1234" } }, here)!, /native coin/);
  assert.match(inviteProblem({ ...good, request: { ...good.request, expiresAt: "soon" } }, here)!, /not an invite/);
});

test("a door list or ticket with the wrong shape gets words, not an engine error", () => {
  assert.deepEqual(parseDoorList(JSON.stringify(door)), door);
  for (const bad of ["{}", "[]", JSON.stringify({ ...door, seats: undefined }), JSON.stringify({ ...door, seats: [] }),
    JSON.stringify({ ...door, poolVault: "0x1234" }), JSON.stringify({ ...door, price: "lots" }),
    JSON.stringify({ ...door, seats: [{ seat: 1 }] }), JSON.stringify({ ...door, chainId: "97" })]) {
    assert.throws(() => parseDoorList(bad), (e: Error) => /not a door list/.test(e.message) && !/Cannot read|undefined \(reading/.test(e.message), bad);
  }
  const { poolVault: _gone, ...noPool } = good;
  assert.throws(() => parseTicket(JSON.stringify(noPool)), /not a Hushstub ticket: its pool address/);
  assert.throws(() => parseTicket(JSON.stringify({ ...good, seat: 0 })), /its seat or chain/);
});

test("a node that did not answer is told apart from a wrong ticket", () => {
  assert.equal(nodeUnreachable(new Error("HTTP request failed. URL: https://x Request body: {}")), true);
  assert.equal(nodeUnreachable(new Error("Failed to fetch")), true);
  assert.equal(nodeUnreachable(new Error("That is not a ticket")), false);
  assert.equal(nodeUnreachable(new Error("Door list is for another pool")), false);
});

test("cashed-out seats are counted apart from paid ones", () => {
  const notes = [
    { noteAddressHash: "11", value: "100", status: "SPENT" },
    { noteAddressHash: "11", value: "100", status: "ACTIVE" },
    { noteAddressHash: "22", value: "100", status: "EXITED" },
    { noteAddressHash: "22", value: "99", status: "SPENT" },
  ];
  assert.deepEqual([...cashedBySeat(door, notes)], [[1, 1], [2, 1]]);
  assert.equal(seatState(1, 0), "PAID");
  assert.equal(seatState(1, 1), "CASHED OUT");
  assert.equal(seatState(2, 1), "PAID x2: 1 cashed out, 1 still in the pool");
  assert.equal(seatState(0, 0), "");
});

test("a blank or nonsense seat count is an error, not a silent 1", () => {
  assert.equal(seatCount("1"), 1);
  assert.equal(seatCount(" 20 "), 20);
  for (const bad of ["", "0", "21", "2.5", "-1", "many"]) assert.throws(() => seatCount(bad), /whole number of seats/, bad);
  assert.equal(plural(1, "seat"), "1 seat");
  assert.equal(plural(3, "seat"), "3 seats");
});

test("one job per group at a time; a second click is refused, not raced", async () => {
  const run = oneAtATime();
  let release!: () => void, ran = 0;
  const first = run("host", async () => { ran++; await new Promise<void>((r) => (release = r)); });
  assert.equal(await run("host", async () => { ran++; }), false, "same group while busy");
  assert.equal(await run("guest", async () => { ran++; }), true, "another group may run");
  release();
  assert.equal(await first, true);
  assert.equal(await run("host", async () => { ran++; }), true, "free again afterwards");
  assert.equal(ran, 3);
});
