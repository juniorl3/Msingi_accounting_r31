import assert from "node:assert/strict";
import { allocate, checkBatch, daysUntil, expiryReport, expiryStatus } from "../src/batchRules.ts";
const B = (id: number, no: string, expiry: string | null, qty: number, on = "2026-10-01", itemId = 1) => ({ id, itemId, batchNo: no, expiry, receivedMilli: qty, receivedOn: on });
// stock leaves earliest expiry first, so what is LEFT is the youngest: 12 on hand of 10+10+10 -> only the latest batch (10) and 2 of the middle one
const bs = [B(1, "A", "2026-12-10", 10_000), B(2, "B", "2027-02-01", 10_000), B(3, "C", "2027-06-01", 10_000)];
let a = allocate(12_000, bs); assert.deepEqual(a.left.map(b => [b.batchNo, b.leftMilli]), [["A", 0], ["B", 2_000], ["C", 10_000]]); assert.equal(a.unbatchedMilli, 0);
a = allocate(30_000, bs); assert.deepEqual(a.left.map(b => b.leftMilli), [10_000, 10_000, 10_000]);
a = allocate(35_000, bs); assert.equal(a.unbatchedMilli, 5_000, "stock bought outside any batch is shown as unbatched, not lost");
a = allocate(0, bs); assert.ok(a.left.every(b => b.leftMilli === 0)); assert.equal(allocate(-5, bs).unbatchedMilli, 0);
assert.deepEqual(allocate(5_000, [B(1, "X", null, 10_000), B(2, "Y", "2026-12-01", 10_000)]).left.map(b => [b.batchNo, b.leftMilli]), [["Y", 0], ["X", 5_000]], "no-expiry stock sells last, so it is what remains");
assert.equal(allocate(10_000, [B(1, "old", "2026-12-01", 8_000, "2026-09-01"), B(2, "new", "2026-12-01", 8_000, "2026-10-01")]).left.find(b => b.batchNo === "new")!.leftMilli, 8_000, "same expiry: the older delivery sells first");
// sum of batch remaining never exceeds on hand
for (const n of [0, 1, 7_777, 20_000, 29_999, 30_000, 99_999]) { const r = allocate(n, bs); assert.equal(r.left.reduce((s, b) => s + b.leftMilli, 0) + r.unbatchedMilli, Math.max(0, n)); }
assert.equal(daysUntil("2026-12-31", "2026-12-01"), 30); assert.equal(daysUntil("2026-11-30", "2026-12-01"), -1);
assert.deepEqual(["2026-11-30", "2026-12-01", "2026-12-31", "2027-01-01", null].map(e => expiryStatus(e, "2026-12-01", 30)), ["expired", "soon", "soon", "ok", "none"]);
const rep = expiryReport([{ itemId: 1, name: "Milk", unit: "l", qtyMilli: 25_000, unitCost: 2000 }, { itemId: 2, name: "Tea", unit: "kg", qtyMilli: 4_000, unitCost: 5000 }], [B(1, "A", "2026-11-20", 10_000), B(2, "B", "2026-12-20", 10_000), B(3, "C", "2027-05-01", 10_000), B(4, "T1", "2027-01-01", 1_000, "2026-10-01", 2)], "2026-12-01", 30);
assert.deepEqual(rep.rows.map(r => [r.batchNo, r.status, r.leftMilli]), [["A", "expired", 5_000], ["B", "soon", 10_000], ["T1", "ok", 1_000], ["C", "ok", 10_000]], "worst first: expired, then soonest");
assert.equal(rep.rows[0].value, 10_000); assert.equal(rep.expiredValue, 10_000); assert.equal(rep.soonValue, 20_000); assert.deepEqual(rep.unbatched.map(u => [u.name, u.qtyMilli]), [["Tea", 3_000]]);
const rep2 = expiryReport([{ itemId: 1, name: "Milk", unit: "l", qtyMilli: 30_000, unitCost: 2000 }], bs.map(b => ({ ...b, expiry: b.id === 1 ? "2026-11-20" : b.expiry })), "2026-12-01", 30); assert.equal(rep2.rows[0].status, "expired"); assert.equal(rep2.expiredValue, 20_000, "10 litres expired at 2,000 each");
assert.deepEqual(checkBatch({ batchNo: "L1", expiry: "2027-01-01", receivedMilli: 5_000, receivedOn: "2026-12-01" }), []);
assert.equal(checkBatch({ batchNo: " ", expiry: "bad", receivedMilli: 0, receivedOn: "x" }).length, 4); assert.match(checkBatch({ batchNo: "L", expiry: "2026-01-01", receivedMilli: 1, receivedOn: "2026-02-01" })[0], /already expired/);
console.log("batch rules tests passed");
