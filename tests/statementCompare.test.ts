import assert from "node:assert/strict";
import { compareBalance, compareIncome, compareRows, comparisonPeriod, changeText, shiftYear } from "../src/statementCompare.ts";
const r = (code: string, name: string, amount: number) => ({ code, name, amount });
// rows align by code; an account in one period only still appears
const rows = compareRows([r("4000", "Sales", 1200), r("4100", "Fees", 50)], [r("4000", "Sales", 1000), r("4200", "Other", 30)]);
assert.deepEqual(rows.map(x => [x.code, x.current, x.previous, x.change, x.pct]), [["4000", 1200, 1000, 200, 20], ["4100", 50, 0, 50, null], ["4200", 0, 30, -30, -100]]);
assert.equal(compareRows([], []).length, 0);
// income statement: totals come from the statements themselves
const stmt = (inc: number, cogs: number, opex: number) => ({ from: "", to: "", income: [r("4000", "Sales", inc)], expenses: [], totalIncome: inc, totalExpenses: cogs + opex, netProfit: inc - cogs - opex, costOfSales: [r("5000", "COGS", cogs)], totalCostOfSales: cogs, grossProfit: inc - cogs, grossMarginPct: null, operatingExpenses: [r("6000", "Rent", opex)], totalOperatingExpenses: opex }) as any;
const ci = compareIncome(stmt(1200, 600, 200), stmt(1000, 500, 200));
assert.deepEqual([ci.gross.current, ci.gross.previous, ci.gross.change, ci.gross.pct], [600, 500, 100, 20]);
assert.deepEqual([ci.net.current, ci.net.previous, ci.net.change], [400, 300, 100]);
assert.deepEqual(ci.sections.map(s => [s.title, s.current, s.upIsGood]), [["Income", 1200, true], ["Cost of goods sold", 600, false], ["Operating expenses", 200, false]]);
assert.equal(ci.net.current, ci.sections[0].current - ci.sections[1].current - ci.sections[2].current, "the pieces add up to the net profit");
// a loss last period: percentage is measured against the size of the old figure
assert.equal(compareIncome(stmt(100, 0, 0), stmt(0, 0, 50)).net.pct, 300);
// balance sheet: equity includes the profit so far
const bs = (a: number, l: number, e: number, p: number, bal = true) => ({ asOf: "", assets: [r("1000", "Cash", a)], liabilities: [r("2000", "Payables", l)], equity: [r("3000", "Capital", e)], currentEarnings: p, totalAssets: a, totalLiabilities: l, totalEquity: e + p, totalLiabilitiesAndEquity: l + e + p, difference: 0, balanced: bal }) as any;
const cb = compareBalance(bs(1000, 300, 500, 200), bs(800, 300, 500, 0, false));
assert.deepEqual(cb.sections.map(s => [s.title, s.current, s.previous]), [["Assets", 1000, 800], ["Liabilities", 300, 300], ["Equity", 700, 500]]);
assert.equal(cb.sections[2].rows.at(-1)!.name, "Profit for the year so far"); assert.deepEqual([cb.balancedNow, cb.balancedBefore], [true, false]);
// comparison periods
assert.deepEqual(comparisonPeriod("2026-11-01", "2026-11-30", "previous"), { from: "2026-10-02", to: "2026-10-31" }, "same length, ending the day before");
assert.deepEqual(comparisonPeriod("2026-01-01", "2026-12-31", "previous"), { from: "2025-01-01", to: "2025-12-31" });
assert.deepEqual(comparisonPeriod("2026-11-01", "2026-11-30", "last_year"), { from: "2025-11-01", to: "2025-11-30" });
assert.equal(shiftYear("2028-02-29", -1), "2027-02-28", "leap day"); assert.equal(shiftYear("2026-12-31", -1), "2025-12-31");
assert.equal(changeText({ change: 200, pct: 20 }, n => `T${n}`), "Up T200 (20%)"); assert.equal(changeText({ change: -5, pct: null }, n => `T${n}`), "Down T5 (new)"); assert.equal(changeText({ change: 0, pct: 0 }, n => `T${n}`), "No change");
console.log("comparative tests passed");
