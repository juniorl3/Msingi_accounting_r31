import assert from "node:assert/strict";
import { checkTransfer, locationValues, splitStock } from "../src/locationRules.ts";
const locs = [{ id: 1, name: "Main store", isMain: true, active: true }, { id: 2, name: "Shop", isMain: false, active: true }, { id: 3, name: "Van", isMain: false, active: true }];
const items = [{ itemId: 10, name: "Rice", unit: "kg", totalMilli: 100_000, unitCost: 2000 }, { itemId: 11, name: "Soap", unit: "pc", totalMilli: 10_000, unitCost: 500 }];
const sp = splitStock(items, locs, [{ locationId: 2, itemId: 10, qtyMilli: 30_000 }, { locationId: 3, itemId: 10, qtyMilli: 20_000 }]);
assert.deepEqual(sp[0].byLocation, { 1: 50_000, 2: 30_000, 3: 20_000 }, "main = total minus the other locations"); assert.deepEqual(sp[1].byLocation, { 1: 10_000, 2: 0, 3: 0 });
for (const s of sp) assert.equal(Object.values(s.byLocation).reduce((a, b) => a + b, 0), s.totalMilli, "the split always adds up to the total");
// a sale of 60 kg (total now 40) while 50 kg is recorded elsewhere: main store is short, and says so
const short = splitStock([{ ...items[0], totalMilli: 40_000 }], locs, [{ locationId: 2, itemId: 10, qtyMilli: 30_000 }, { locationId: 3, itemId: 10, qtyMilli: 20_000 }]);
assert.equal(short[0].byLocation[1], -10_000); assert.equal(short[0].mainShort, true); assert.equal(sp[0].mainShort, false);
assert.deepEqual(locationValues(sp, locs), { 1: 50 * 2000 + 10 * 500, 2: 60_000, 3: 40_000 });
const names = { 10: "Rice", 11: "Soap" };
assert.deepEqual(checkTransfer(1, 2, [{ itemId: 10, qtyMilli: 5_000 }], { 10: 50_000 }, names), []);
assert.match(checkTransfer(1, 1, [{ itemId: 10, qtyMilli: 1 }], { 10: 5 }, names)[0], /different/); assert.match(checkTransfer(0, 2, [], {}, names)[0], /Choose where/);
assert.ok(checkTransfer(1, 2, [], {}, names).some(p => /at least one item/.test(p)));
assert.ok(checkTransfer(1, 2, [{ itemId: 10, qtyMilli: 60_000 }], { 10: 50_000 }, names).some(p => /Only 50 of Rice/.test(p)), "cannot move more than the source holds");
assert.ok(checkTransfer(1, 2, [{ itemId: 10, qtyMilli: 0 }], { 10: 50_000 }, names).some(p => /above zero/.test(p)));
assert.ok(checkTransfer(1, 2, [{ itemId: 10, qtyMilli: 1 }, { itemId: 10, qtyMilli: 1 }], { 10: 50_000 }, names).some(p => /twice/.test(p)));
console.log("location rules tests passed");

// r31: transfer tips
{
  const { transferTips } = await import("../src/locationRules.ts");
  const locs = [{ id: 1, name: "Shop", isMain: true, active: true }, { id: 2, name: "Store", isMain: false, active: true }, { id: 3, name: "Yard", isMain: false, active: true }];
  const sp = (itemId: number, name: string, by: Record<number, number>) => ({ itemId, name, unit: "kg", totalMilli: Object.values(by).reduce((a, b) => a + b, 0), unitCost: 100, byLocation: by, mainShort: (by[1] ?? 0) < 0 });
  const split = [sp(1, "Rice", { 1: 2_000, 2: 40_000, 3: 5_000 }), sp(2, "Sugar", { 1: 0, 2: 10_000, 3: 0 }), sp(3, "Soap", { 1: 30_000, 2: 40_000, 3: 0 }), sp(4, "Salt", { 1: 0, 2: 0, 3: 0 }), sp(5, "Oil", { 1: 3_000, 2: 9_000, 3: 0 })];
  const tips = transferTips(split, locs, { 1: 10_000, 2: 0, 3: 10_000, 4: 5_000, 5: 0 });
  assert.deepEqual(tips.map(t => t.name), ["Sugar", "Rice"], "empty first; Soap is fine; Salt has nothing anywhere; Oil has no level and is not empty");
  const rice = tips.find(t => t.name === "Rice")!; assert.equal(rice.fromName, "Store"); assert.equal(rice.suggestMilli, 18_000, "up to twice the warning level (20 - 2), within what is held elsewhere");
  assert.equal(tips[0].suggestMilli, 0, "no warning level: no quantity suggested");
  assert.equal(transferTips(split, locs.slice(0, 1), {}).length, 0, "one location: nothing to suggest");
  const small = transferTips([sp(9, "Tin", { 1: 0, 2: 3_000, 3: 0 })], locs, { 9: 10_000 })[0]; assert.equal(small.suggestMilli, 3_000, "never more than the others hold");
}
console.log("transfer tips passed");
