import assert from "node:assert/strict";
import { checkReplenishSettings, seasonalFactor, cashIntelligence, customerIntelligence, monthPace, performanceAlerts, replenishment, salesForecast, sortRecs, toWeeks, unusualExpenses } from "../src/intelligence.ts";

// ---- determinism: same input, same output ----
const input = { today: "2026-12-01", openingCash: 500_000, receivables: [{ dueDate: "2026-12-10", outstanding: 800_000 }], payables: [{ dueDate: "2026-12-05", outstanding: 900_000 }], weeklyRunIn: 100_000, weeklyRunOut: 150_000 };
assert.deepEqual(cashIntelligence(input), cashIntelligence(input));

// ---- cash: forecast runs out -> high recommendation naming the biggest overdue invoice ----
let c = cashIntelligence(input, [{ name: "Acme Ltd", outstanding: 800_000, dueDate: "2026-11-20" }]);
assert.ok(c.base.firstNegativeWeek !== null); assert.equal(c.recommendations[0].severity, "high"); assert.match(c.recommendations[0].action, /Acme Ltd/);
// healthy base, fragile cautious case -> medium
c = cashIntelligence({ ...input, openingCash: 2_000_000, weeklyRunOut: 90_000, weeklyRunIn: 100_000, payables: [], receivables: [{ dueDate: "2026-12-03", outstanding: 3_000_000 }] });
assert.equal(c.base.firstNegativeWeek, null);
c = cashIntelligence({ ...input, openingCash: 3_000_000, payables: [], receivables: [], weeklyRunIn: 100_000, weeklyRunOut: 100_000 }); assert.equal(c.recommendations.length, 0, "steady cash gives no noise");
assert.ok(cashIntelligence({ ...input, openingCash: 100_000, payables: [{ dueDate: "2026-12-02", outstanding: 400_000 }], receivables: [] }).recommendations.some(r => /exceed the cash/.test(r.title)));

// ---- sales forecast ----
const wk = (a: number[]) => a.map((amount, i) => ({ start: new Date((20300 + i * 7) * 86400000).toISOString().slice(0, 10), amount }));
assert.equal(salesForecast(wk([1, 2, 3])), null, "too little history is refused, not guessed");
let f = salesForecast(wk([100, 100, 100, 100, 100, 100, 100, 100]).map(w => ({ ...w, amount: w.amount * 1000 })))!;
assert.ok(f.weeks.every(w => w.expected === 100_000 && w.low === 100_000 && w.high === 100_000)); assert.equal(f.confidence, "high"); assert.equal(f.recommendations.length, 0);
f = salesForecast(wk([200, 190, 180, 170, 160, 150, 140, 130]).map(w => ({ ...w, amount: w.amount * 1000 })))!;
assert.ok(f.trendPerWeek < 0 && f.weeks[0].expected < 130_000 && f.weeks[0].expected > 100_000, "damped: continues the fall, but only half as fast");
assert.ok(f.recommendations.some(r => /trending down/.test(r.title)));
f = salesForecast(wk([100, 100, 100, 100, 100, 100, 100, 30]).map(w => ({ ...w, amount: w.amount * 1000 })))!;
assert.ok(f.recommendations.some(r => /below the weeks before/.test(r.title) && r.severity === "high"));
assert.ok(f.weeks.every(w => w.low >= 0 && w.low <= w.expected && w.expected <= w.high));
// weekly bucketing leaves out the unfinished week and fills gaps with zero
const w = toWeeks([{ date: "2026-11-02", amount: 10 }, { date: "2026-11-04", amount: 5 }, { date: "2026-11-23", amount: 7 }, { date: "2026-12-02", amount: 999 }], "2026-12-02");
assert.deepEqual(w.map(x => x.start), ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]); assert.deepEqual(w.map(x => x.amount), [15, 0, 0, 7]);
assert.deepEqual(toWeeks([], "2026-12-02"), []);
assert.equal(monthPace("2026-12-03", 1, 1), null, "too early in the month to judge");
assert.equal(monthPace("2026-12-15", 100, 100), null); assert.equal(monthPace("2026-12-15", 70, 100)!.severity, "medium"); assert.equal(monthPace("2026-12-15", 40, 100)!.severity, "high"); assert.equal(monthPace("2026-12-15", 130, 100)!.severity, "low");

// ---- replenishment ----
const today = "2026-12-01", sold = (perDayMilli: number, days = 60) => Array.from({ length: days }, (_, k) => ({ date: new Date((Date.parse(today) / 86400000 - k) * 86400000).toISOString().slice(0, 10), qtyMilli: perDayMilli })).filter(x => x.date <= today);
const items = [
  { itemId: 1, name: "Rice", unit: "kg", qtyMilli: 20_000, unitCost: 2000, reorderMilli: 0, sold: sold(10_000) },        // 10 kg a day, 2 days left
  { itemId: 2, name: "Sugar", unit: "kg", qtyMilli: 90_000, unitCost: 3000, reorderMilli: 0, sold: sold(10_000) },       // 9 days: above lead, below reorder point (100)
  { itemId: 3, name: "Salt", unit: "kg", qtyMilli: 500_000, unitCost: 500, reorderMilli: 0, sold: sold(10_000) },        // plenty
  { itemId: 4, name: "Old tin", unit: "pc", qtyMilli: 40_000, unitCost: 1000, reorderMilli: 0, sold: [] },               // no sales
  { itemId: 5, name: "Flour", unit: "kg", qtyMilli: 0, unitCost: 1500, reorderMilli: 0, sold: sold(5_000) },             // out
  { itemId: 6, name: "Unused", unit: "pc", qtyMilli: 0, unitCost: 0, reorderMilli: 0, sold: [] },                       // never sold, none held: say nothing
];
const rp = replenishment(items, today); const by = (id: number) => rp.lines.find(l => l.itemId === id)!;
assert.equal(by(1).priority, "order_now"); assert.equal(by(1).perDayMilli, 10_000); assert.equal(by(1).daysCover, 2);
assert.equal(by(1).suggestMilli, 10_000 * (7 + 3 + 14) - 20_000, "tops up to lead + safety + cover days of demand"); assert.equal(by(1).estCost, 220 * 2000);
assert.equal(by(2).priority, "order_soon"); assert.equal(by(3).priority, "ok"); assert.equal(by(3).suggestMilli, 0); assert.equal(by(4).priority, "slow"); assert.equal(by(5).priority, "order_now"); assert.equal(by(6).priority, "ok");
assert.deepEqual(rp.lines.slice(0, 2).map(l => l.itemId).sort(), [1, 5]);
assert.ok(rp.recommendations.every(r => r.area === "stock" && r.basis.length > 10));
assert.ok(rp.recommendations.some(r => /Do not reorder/.test(r.action)), "slow stock is told NOT to be reordered");
assert.deepEqual(replenishment(items, today), rp, "deterministic");

// ---- customers ----
const cp = (name: string, revenue: number, cost: number, tracked = revenue) => ({ customerId: name.length, name, invoices: 2, revenue, cost, profit: revenue - cost, marginPct: Math.round((revenue - cost) / revenue * 1000) / 10, trackedRevenue: tracked, untrackedRevenue: 0, outstanding: 0 } as any);
let cr = customerIntelligence([cp("Loser", 100_000, 120_000), cp("Thin", 300_000, 270_000), cp("Good A", 300_000, 150_000), cp("Good B", 300_000, 150_000)]);
assert.ok(cr.some(r => /Loser is costing/.test(r.title) && r.severity === "high" && r.amount === 20_000)); assert.ok(cr.some(r => /Thin earns a thin margin/.test(r.title)));
cr = customerIntelligence([cp("Big", 900_000, 450_000), cp("B", 50_000, 25_000), cp("C", 50_000, 25_000)]); assert.ok(cr.some(r => /Big is 90% of your sales/.test(r.title)));
assert.equal(customerIntelligence([{ ...cp("NoCost", 100_000, 0, 0), marginPct: null }]).length, 0, "no cost tracking, no margin verdict");

// ---- unusual expenses ----
const e = (id: number, date: string, amount: number, code = "6100") => ({ id, date, code, account: "Repairs", amount, description: "d" + id });
const past = Array.from({ length: 8 }, (_, k) => e(k, `2026-0${1 + k % 8}-10`, 100_000 + k * 1000));
let ue = unusualExpenses([...past, e(100, "2026-11-25", 900_000)], "2026-12-01"); assert.equal(ue.length, 1); assert.equal(ue[0].severity, "high"); assert.match(ue[0].action, /authorised person/);
assert.equal(unusualExpenses([...past, e(100, "2026-11-25", 120_000)], "2026-12-01").length, 0, "normal entries are not flagged");
assert.equal(unusualExpenses([...past, e(100, "2026-11-25", 30_000)], "2026-12-01").length, 0, "small amounts are not flagged");
assert.equal(unusualExpenses([e(1, "2026-11-28", 400_000, "6900")], "2026-12-01").length, 0, "a young business has no history to compare with: no first-time flood");
ue = unusualExpenses([e(0, "2026-06-01", 10_000, "6200"), e(1, "2026-11-28", 400_000, "6900")], "2026-12-01"); assert.match(ue[0].title, /First spending/);
assert.equal(unusualExpenses([e(1, "2026-09-28", 900_000, "6900")], "2026-12-01").length, 0, "old entries are not alerts");

// ---- KPI alerts ----
const k = { today: "2026-12-01", thisMonth: { income: 1_000_000, costOfSales: 700_000, expenses: 200_000 }, prevMonth: { income: 1_000_000, costOfSales: 500_000, expenses: 200_000 }, receivables: 2_000_000, creditSales90: 3_000_000, stockOuts: 2 };
const pa = performanceAlerts(k); assert.ok(pa.some(r => /margin fell from 50.0% to 30.0%/.test(r.title) && r.severity === "high")); assert.ok(pa.some(r => /about 60 days/.test(r.title))); assert.ok(pa.some(r => /2 items are out of stock/.test(r.title)));
assert.equal(performanceAlerts({ ...k, thisMonth: { income: 1_000_000, costOfSales: 500_000, expenses: 200_000 }, receivables: 0, stockOuts: 0 }).length, 0);
assert.ok(performanceAlerts({ ...k, thisMonth: { income: 1_000_000, costOfSales: 500_000, expenses: 1_500_000 } }).some(r => /Expenses were higher than income/.test(r.title)));

// ---- ordering and the recommend-only rule ----
const sorted = sortRecs([...pa, ...rp.recommendations, ...cr]); for (let i = 1; i < sorted.length; i++) assert.ok({ high: 0, medium: 1, low: 2 }[sorted[i - 1].severity] <= { high: 0, medium: 1, low: 2 }[sorted[i].severity]);
import { readFileSync } from "node:fs";
for (const f of ["intelligence.ts", "intelligenceDb.ts"]) { const src = readFileSync(new URL("../src/" + f, import.meta.url), "utf8"); assert.doesNotMatch(src.replace(/\/\/.*$/gm, ""), /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b|withTransaction|postJournal|createJournal|\.execute\(/, f + " must not write"); }

// ---- returns, settings and seasonality (r15) ----
const retItems = [{ itemId: 9, name: "Beans", unit: "kg", qtyMilli: 50_000, unitCost: 1000, reorderMilli: 0, sold: [...sold(10_000), { date: "2026-11-30", qtyMilli: -600_000 }] }];
assert.equal(replenishment(retItems, today).lines[0].perDayMilli, Math.max(0, Math.round((sold(10_000).filter(x => x.date > "2026-10-02").reduce((t, x) => t + x.qtyMilli, 0) - 600_000) / 60)), "returns are taken off demand");
assert.equal(replenishment([{ ...retItems[0], sold: [{ date: "2026-11-30", qtyMilli: -5000 }] }], today).lines[0].perDayMilli, 0, "never negative demand");
const long = replenishment(items, today, { leadDays: 14, safetyDays: 3, coverDays: 14, windowDays: 60 }), by14 = (id: number) => long.lines.find(l => l.itemId === id)!;
assert.equal(by14(2).priority, "order_now", "a longer delivery time brings the order forward (9 days left < 14)");
assert.deepEqual(checkReplenishSettings({ leadDays: 7, safetyDays: 3, coverDays: 14, windowDays: 60 }), []);
assert.equal(checkReplenishSettings({ leadDays: -1, safetyDays: 3.5, coverDays: 500, windowDays: 3 }).length, 4);
const mo: Record<string, number> = { "2025-10": 100, "2025-11": 100, "2025-12": 130, "2026-10": 120, "2026-11": 120 };
assert.equal(seasonalFactor(mo, "2026-12-01", "2026-12"), 1.3, "December ran 30% above the Oct-Nov base last year");
assert.equal(seasonalFactor({ ...mo, "2025-12": 1000 }, "2026-12-01", "2026-12"), 1.4, "capped");
assert.equal(seasonalFactor({ "2026-10": 1 }, "2026-12-01", "2026-12"), null, "no year of history, no seasonal adjustment");
const seasonal = salesForecast(wk([100, 100, 100, 100, 100, 100, 100, 100]).map(w => ({ ...w, amount: w.amount * 1000 })), 4, () => 1.2)!;
assert.ok(seasonal.weeks.every(w => w.expected === 120_000) && /same season/.test(seasonal.method));
const many = Array.from({ length: 40 }, (_, k) => ({ itemId: 100 + k, name: "Dead " + k, unit: "pc", qtyMilli: 1000, unitCost: 1000 + k, reorderMilli: 0, sold: [] }));
const flood = replenishment(many, today); assert.equal(flood.recommendations.length, 1, "40 slow items give one summary, not 40 cards"); assert.match(flood.recommendations[0].title, /40 items had no sales/); assert.equal(flood.lines.length, 40, "the per-item data is still there");
// ---- reorder follows what sells; the Stock page warn level alone does not trigger an order ----
const warnOnly = [
  { itemId: 20, name: "Pen", unit: "pc", qtyMilli: 5_000, unitCost: 500, reorderMilli: 12_000, sold: [] },
  { itemId: 21, name: "Beans", unit: "kg", qtyMilli: 90_000, unitCost: 2000, reorderMilli: 120_000, sold: sold(10_000) },
];
const wo = replenishment(warnOnly, today), wl = (id: number) => wo.lines.find(l => l.itemId === id)!;
assert.equal(wl(20).priority, "slow"); assert.equal(wl(20).belowWarn, true, "flagged so the screen can explain the difference");
assert.equal(wl(21).priority, "order_soon", "an item that sells and is under its warn level is ordered");
assert.ok(!wo.recommendations.some(r => /Pen/.test(r.title) && /Order/.test(r.action)));
console.log("intelligence tests passed");
import { expiryRecommendations } from "../src/intelligence.ts";
const er = expiryRecommendations({ warnDays: 30, expiredValue: 50_000, soonValue: 20_000, rows: [
  { name: "Milk", batchNo: "M1", expiry: "2026-11-20", status: "expired", daysLeft: -11, value: 50_000, leftMilli: 5000 }, { name: "Yogurt", batchNo: "Y1", expiry: "2026-12-20", status: "soon", daysLeft: 19, value: 20_000, leftMilli: 4000 }, { name: "Tea", batchNo: "T1", expiry: "2027-06-01", status: "ok", daysLeft: 180, value: 1, leftMilli: 1 }] });
assert.deepEqual(er.map(r => r.severity), ["high", "medium"]); assert.match(er[0].action, /write them off/); assert.equal(expiryRecommendations({ warnDays: 30, expiredValue: 0, soonValue: 0, rows: [] }).length, 0);
console.log("expiry recommendation tests passed");
