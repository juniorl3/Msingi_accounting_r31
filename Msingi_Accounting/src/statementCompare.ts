// Comparative financial statements. PURE: lines up two statements (this period vs an earlier one) account by account.
// No new accounting is calculated here: every figure comes from the existing posted-journal statements, so the comparison always ties to them.
import type { BalanceSheet, IncomeStatement, StatementRow } from "./ledger.ts";

export type Basis = "previous" | "last_year" | "custom";
export type CompRow = { code: string; name: string; current: number; previous: number; change: number; pct: number | null };
export type CompSection = { title: string; rows: CompRow[]; current: number; previous: number; change: number; pct: number | null; /** true when more is good news (income, profit, assets); false for costs. */ upIsGood: boolean };

const pctOf = (change: number, previous: number): number | null => (previous === 0 ? null : Math.round(change / Math.abs(previous) * 1000) / 10);
const mk = (current: number, previous: number) => ({ current, previous, change: current - previous, pct: pctOf(current - previous, previous) });

/** Account-by-account comparison. An account present in only one period shows 0 in the other, so nothing is dropped. */
export function compareRows(cur: StatementRow[], prev: StatementRow[]): CompRow[] {
  const m = new Map<string, CompRow>();
  for (const r of prev) m.set(r.code, { code: r.code, name: r.name, ...mk(0, r.amount) });
  for (const r of cur) { const p = m.get(r.code)?.previous ?? 0; m.set(r.code, { code: r.code, name: r.name, ...mk(r.amount, p) }); }
  return [...m.values()].sort((a, b) => (a.code || "\uffff").localeCompare(b.code || "\uffff") || a.name.localeCompare(b.name)); // unnumbered lines (profit so far) go last
}
const sum = (rows: CompRow[], k: "current" | "previous") => rows.reduce((s, r) => s + r[k], 0);
const section = (title: string, a: StatementRow[], b: StatementRow[], upIsGood: boolean, ta?: number, tb?: number): CompSection => {
  const rows = compareRows(a, b), c = ta ?? sum(rows, "current"), p = tb ?? sum(rows, "previous");
  return { title, rows, upIsGood, ...mk(c, p) };
};

export type ComparativeIncome = { sections: CompSection[]; gross: CompSection; net: CompSection };
/** Income statement for two periods. Sections: income, cost of goods sold, operating expenses; then gross profit and net profit. */
export function compareIncome(cur: IncomeStatement, prev: IncomeStatement): ComparativeIncome {
  const sections = [
    section("Income", cur.income, prev.income, true, cur.totalIncome, prev.totalIncome),
    section("Cost of goods sold", cur.costOfSales, prev.costOfSales, false, cur.totalCostOfSales, prev.totalCostOfSales),
    section("Operating expenses", cur.operatingExpenses, prev.operatingExpenses, false, cur.totalOperatingExpenses, prev.totalOperatingExpenses),
  ];
  const line = (title: string, c: number, p: number): CompSection => ({ title, rows: [], upIsGood: true, ...mk(c, p) });
  return { sections, gross: line("Gross profit", cur.grossProfit, prev.grossProfit), net: line("Net profit", cur.netProfit, prev.netProfit) };
}
export type ComparativeBalance = { sections: CompSection[]; balancedNow: boolean; balancedBefore: boolean };
/** Balance sheet at two dates. Current-year earnings are shown inside equity so each side still adds up. */
export function compareBalance(cur: BalanceSheet, prev: BalanceSheet): ComparativeBalance {
  const eqRows = (b: BalanceSheet): StatementRow[] => [...b.equity, { code: "", name: "Profit for the year so far", amount: b.currentEarnings }];
  return { balancedNow: cur.balanced, balancedBefore: prev.balanced, sections: [
    section("Assets", cur.assets, prev.assets, true, cur.totalAssets, prev.totalAssets),
    section("Liabilities", cur.liabilities, prev.liabilities, false, cur.totalLiabilities, prev.totalLiabilities),
    section("Equity", eqRows(cur), eqRows(prev), true, cur.totalEquity, prev.totalEquity),
  ] };
}

// ---------- the comparison period ----------
const day = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
const iso = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function shiftYear(d: string, by: number): string { const [y, m, dd] = d.split("-").map(Number); return `${y + by}-${String(m).padStart(2, "0")}-${String(Math.min(dd, lastDayOfMonth(y + by, m))).padStart(2, "0")}`; }
/** The earlier period to compare with: the same-length period just before, or the same dates one year earlier. */
export function comparisonPeriod(from: string, to: string, basis: Exclude<Basis, "custom">): { from: string; to: string } {
  if (basis === "last_year") return { from: shiftYear(from, -1), to: shiftYear(to, -1) };
  const len = day(to) - day(from) + 1; return { from: iso(day(from) - len), to: iso(day(from) - 1) };
}
/** One-sentence reading of a line for the screen: "up 12.5%" with good or bad colouring decided by the caller. */
export const changeText = (c: { change: number; pct: number | null }, money: (n: number) => string) => c.change === 0 ? "No change" : `${c.change > 0 ? "Up" : "Down"} ${money(Math.abs(c.change))}${c.pct === null ? " (new)" : ` (${Math.abs(c.pct)}%)`}`;
/** Rows as plain cells for CSV: the reports toolbar exports the on-screen table, this is for tests and anyone who needs the raw figures. */
export const flatten = (secs: CompSection[]) => secs.flatMap(s => [[s.title, "", s.current, s.previous, s.change, s.pct ?? ""], ...s.rows.map(r => [r.code, r.name, r.current, r.previous, r.change, r.pct ?? ""])]);
