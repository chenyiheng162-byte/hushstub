// A host tab that scanned or withdrew slowly must not write over what another tab did meanwhile.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeEvent, type EventRecord } from "../web/src/ticket.ts";

const event = (name: string, slot: string, paid: Record<number, number> = {}, cashed: Record<number, number> = {}) =>
  ({ door: { event: name, seats: [{ seat: 1, noteAddressHash: slot }] }, paid, cashed }) as unknown as EventRecord;

test("a replaced event or seat is not written back", () => {
  assert.equal(mergeEvent(event("new", "7"), event("old", "7", { 1: 1 })), undefined);
  assert.equal(mergeEvent(event("e", "8"), event("e", "7", { 1: 1 })), undefined);
  assert.equal(mergeEvent(undefined, event("e", "7")), undefined);
});

test("counts another tab saved are not lowered", () => {
  const merged = mergeEvent(event("e", "7", { 1: 2 }, { 1: 1 }), event("e", "7", { 1: 1 }, {}))!;
  assert.deepEqual([merged.paid, merged.cashed], [{ 1: 2 }, { 1: 1 }]);
});
