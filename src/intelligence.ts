// Msingi Intelligence: deterministic recommendations built from the books. PURE: no database, no network, no randomness, no clock.
// RULE: this module only RECOMMENDS. It returns text and numbers for a person to read; nothing here (or in intelligenceDb.ts) can post, change or delete
// a financial record. The same inputs always give the same outputs, so every figure can be re-derived by hand from the `basis` line.
import { forecastCash } from "./insightsCalc.ts";
import type { Forecast, ForecastInput, CustomerProfit, Severity } from "./insightsCalc.ts";

export type Area = "cash" | "sales" | "stock" | "customers" | "expenses" | "performance";
export type Recommendation = { area: Area; severity: Severity; title: string; detail: string; action: string; basis: string; amount?: number };
const SEV_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
export const sortRecs = (r: Recommendation[]) => [...r].sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.amount ?? 0) - (a.amount ?? 0) || a.title.localeCompare(b.title));

const day = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const addDays = (iso: string, n: number) => new Date((day(iso) + n) * 86400000).toISOString().slice(0, 10);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))); };
const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

// ---------- 1. predictive cash flow ----------
export type CashScenarios = { base: Forecast; cautious: Forecast; recommendations: Recommendation[] };
/** Base plan plus a cautious case (customers pay 14 days late, takings 20% lower). Recommendations name the invoices and bills that move the result. */
export function cashIntelligence(i: ForecastInput, bigInvoices: Array<{ name: string; outstanding: number; dueDate: string }> = [], buffer = 0): CashScenarios {
  const shift = (d: string) => addDays(d, 14);
  const base = forecastCash(i);
  const cautious = forecastCash({ ...i, receivables: i.receivables.map(r => ({ ...r, dueDate: shift(r.dueDate) })), weeklyRunIn: Math.round(i.weeklyRunIn * 0.8) });
  const rec: Recommendation[] = [];
  const basis = `Opening cash ${fmt(i.openingCash)}; weekly takings ${fmt(i.weeklyRunIn)}, weekly spending ${fmt(i.weeklyRunOut)}; open invoices and bills placed by due date.`;
  if (base.firstNegativeWeek !== null) rec.push({ area: "cash", severity: "high", title: `Cash is forecast to run out in week ${base.firstNegativeWeek}`, detail: `The lowest point is TZS ${fmt(base.lowestClosing)} in week ${base.lowestWeek}.`, action: `Collect overdue invoices first${bigInvoices[0] ? `, starting with ${bigInvoices[0].name} (TZS ${fmt(bigInvoices[0].outstanding)})` : ""}, and ask suppliers to move due dates beyond week ${base.firstNegativeWeek}.`, basis, amount: Math.abs(base.lowestClosing) });
  else if (cautious.firstNegativeWeek !== null) rec.push({ area: "cash", severity: "medium", title: `Cash holds in the plan but runs out in week ${cautious.firstNegativeWeek} if customers pay 14 days late`, detail: `Cautious case lowest point: TZS ${fmt(cautious.lowestClosing)}.`, action: "Follow up the largest open invoices before their due dates and avoid new large purchases until they are collected.", basis, amount: Math.abs(cautious.lowestClosing) });
  else if (buffer > 0 && base.lowestClosing < buffer) rec.push({ area: "cash", severity: "low", title: "Cash stays positive but dips below your safety buffer", detail: `Lowest point TZS ${fmt(base.lowestClosing)} against a buffer of TZS ${fmt(buffer)}.`, action: "Plan collections so that week is covered.", basis, amount: buffer - base.lowestClosing });
  const week1 = base.weeks[0]; if (week1 && week1.supplierPayments > 0 && week1.supplierPayments > i.openingCash) rec.push({ area: "cash", severity: "high", title: "Bills due now exceed the cash on hand", detail: `TZS ${fmt(week1.supplierPayments)} due in week 1 against TZS ${fmt(i.openingCash)} in cash and bank.`, action: "Pay the most urgent bills first and agree dates with the rest.", basis, amount: week1.supplierPayments - i.openingCash });
  return { base, cautious, recommendations: rec };
}

// ---------- 2. sales forecasting ----------
export type WeekSales = { start: string; amount: number }; // start = Monday of a COMPLETE week
export type SalesForecast = { weeks: Array<{ start: string; expected: number; low: number; high: number }>; method: string; confidence: "low" | "medium" | "high"; weeklyAverage: number; trendPerWeek: number; recommendations: Recommendation[] };
/** Weekly sales over the next `ahead` weeks. Method: least-squares trend over the last 8 weeks, damped by half, range from the spread of the trend's errors. Needs 6+ weeks. */
/** Same-season factor: how last year's `targetMonth` compared with last year's two months that match the recent base period. Null unless a full year of history exists. Capped at 0.7 to 1.4. */
export function seasonalFactor(monthly: Record<string, number>, today: string, targetMonth: string): number | null {
  const sh = (m: string, by: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + by, 1)).toISOString().slice(0, 7); };
  const cur = today.slice(0, 7), base = [sh(cur, -13), sh(cur, -14)].map(m => monthly[m]), ly = monthly[sh(targetMonth, -12)];
  if (ly === undefined || base.some(b => b === undefined || b <= 0) || ly <= 0) return null;
  return Math.min(1.4, Math.max(0.7, ly / mean(base as number[])));
}
export function salesForecast(history: WeekSales[], ahead = 4, seasonal?: (weekStart: string) => number | null): SalesForecast | null {
  const h = history.slice(-8); if (h.length < 6) return null;
  const n = h.length, xs = h.map((_, k) => k), ys = h.map(w => w.amount), mx = mean(xs), my = mean(ys);
  const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0), slope = sxx ? xs.reduce((s, x, k) => s + (x - mx) * (ys[k] - my), 0) / sxx : 0, icpt = my - slope * mx;
  const resid = ys.map((y, k) => y - (icpt + slope * k)), spread = sd(resid) * 1.28; // ~80% band
  const damped = slope * 0.5, last = h[n - 1].start;
  let seasonUsed = false;
  const weeks = Array.from({ length: ahead }, (_, k) => { const start = addDays(last, 7 * (k + 1)), f = seasonal?.(start) ?? 1; if (f !== 1) seasonUsed = true; const expected = Math.max(0, Math.round((icpt + slope * (n - 1) + damped * (k + 1)) * f)); return { start, expected, low: Math.max(0, Math.round(expected - spread * f)), high: Math.round(expected + spread * f) }; });
  const rel = my > 0 ? spread / my : 1, confidence = h.length >= 8 && rel < 0.25 ? "high" : rel < 0.5 ? "medium" : "low";
  const rec: Recommendation[] = [], basis = `Last ${n} complete weeks: average ${fmt(my)}, trend ${slope >= 0 ? "+" : ""}${fmt(slope)} a week, 80% range ±${fmt(spread)}.`;
  const lastW = ys[n - 1];
  const prior = mean(ys.slice(0, -1));
  if (prior > 0 && lastW < prior * 0.75) rec.push({ area: "sales", severity: lastW < prior * 0.5 ? "high" : "medium", title: `Last week's sales were ${Math.round((1 - lastW / prior) * 100)}% below the weeks before`, detail: `TZS ${fmt(lastW)} against an average of TZS ${fmt(prior)}.`, action: "Check for a closed day, a stock-out of a top item, or a price change before assuming demand has fallen.", basis, amount: Math.round(prior - lastW) });
  if (my > 0 && slope < -0.05 * my) rec.push({ area: "sales", severity: "medium", title: "Sales are trending down", detail: `The trend is ${fmt(slope)} a week (${Math.round(slope / my * 100)}% of the average).`, action: "Review top-selling items for stock-outs and consider a promotion for slow weekdays.", basis, amount: Math.abs(Math.round(slope * 4)) });
  return { weeks, method: seasonUsed ? "8-week trend, damped by half, adjusted for the same season last year" : "8-week trend, damped by half", confidence, weeklyAverage: Math.round(my), trendPerWeek: Math.round(slope), recommendations: rec };
}

/** Month-to-date sales compared with the same number of days last month. Returns null when too early in the month to say. */
export function monthPace(today: string, thisMonthToDate: number, lastMonthSameDays: number): Recommendation | null {
  const dom = Number(today.slice(8, 10)); if (dom < 7 || lastMonthSameDays <= 0) return null;
  const change = (thisMonthToDate - lastMonthSameDays) / lastMonthSameDays, basis = `Days 1 to ${dom}: this month ${fmt(thisMonthToDate)}, last month ${fmt(lastMonthSameDays)}.`;
  if (change <= -0.2) return { area: "performance", severity: change <= -0.4 ? "high" : "medium", title: `Sales this month are ${Math.round(-change * 100)}% behind last month's pace`, detail: `TZS ${fmt(thisMonthToDate)} so far against TZS ${fmt(lastMonthSameDays)} at the same point.`, action: "Look at the daily sales and top items to see where the gap is.", basis, amount: Math.round(lastMonthSameDays - thisMonthToDate) };
  if (change >= 0.2) return { area: "performance", severity: "low", title: `Sales this month are ${Math.round(change * 100)}% ahead of last month's pace`, detail: `TZS ${fmt(thisMonthToDate)} so far against TZS ${fmt(lastMonthSameDays)}.`, action: "Check stock cover on the best sellers so you do not run out.", basis, amount: Math.round(thisMonthToDate - lastMonthSameDays) };
  return null;
}

// ---------- 3. stock replenishment ----------
export type StockFact = { itemId: number; name: string; unit: string; qtyMilli: number; unitCost: number; reorderMilli: number; sold: Array<{ date: string; qtyMilli: number }>; /** Where the stock is held, e.g. "Shop 10, Store 30". Shown on order suggestions when there are several locations. */ places?: string };
export type ReplenishSettings = { leadDays: number; safetyDays: number; coverDays: number; windowDays: number };
export const DEFAULT_REPLENISH: ReplenishSettings = { leadDays: 7, safetyDays: 3, coverDays: 14, windowDays: 60 };
export type ReplenishLine = { itemId: number; name: string; unit: string; onHandMilli: number; perDayMilli: number; daysCover: number | null; reorderPointMilli: number; suggestMilli: number; estCost: number; priority: "order_now" | "order_soon" | "ok" | "slow"; belowWarn: boolean };
const qty = (m: number) => (m / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 });
/** What to buy, how much, and why. Sales returns arrive as negative `sold` quantities on the return date, so returned goods do not count as demand. Demand = average daily units sold in the window; suggested quantity brings stock up to lead time + safety + cover days of demand. */
export function replenishment(items: StockFact[], today: string, s: ReplenishSettings = DEFAULT_REPLENISH): { lines: ReplenishLine[]; recommendations: Recommendation[] } {
  const from = addDays(today, -s.windowDays), lines: ReplenishLine[] = [], rec: Recommendation[] = [], slowRecs: Recommendation[] = [];
  for (const it of items) {
    const soldQty = Math.max(0, it.sold.filter(x => x.date > from && x.date <= today).reduce((t, x) => t + x.qtyMilli, 0)), perDay = soldQty / s.windowDays;
    const cover = perDay > 0 ? it.qtyMilli / perDay : null, rp = Math.round(perDay * (s.leadDays + s.safetyDays));
    const target = Math.round(perDay * (s.leadDays + s.safetyDays + s.coverDays)), need = Math.max(0, target - it.qtyMilli);
    // Reordering follows what actually sells. The "warn at" level on the Stock page is a fixed number the owner typed in; it only lifts the trigger point for items that DO sell.
    const belowWarn = it.reorderMilli > 0 && it.qtyMilli <= it.reorderMilli;
    let priority: ReplenishLine["priority"] = "ok";
    if (perDay > 0 && (it.qtyMilli <= 0 || (cover as number) < s.leadDays)) priority = "order_now";
    else if (perDay > 0 && it.qtyMilli <= Math.max(rp, it.reorderMilli)) priority = "order_soon";
    else if (perDay === 0 && it.qtyMilli > 0 && it.unitCost > 0) priority = "slow";
    else if (perDay === 0 && it.reorderMilli > 0 && it.qtyMilli <= it.reorderMilli) priority = "order_soon";
    const suggest = priority === "order_now" || priority === "order_soon" ? Math.max(need, it.reorderMilli > it.qtyMilli ? it.reorderMilli - it.qtyMilli : 0) : 0;
    const line: ReplenishLine = { itemId: it.itemId, name: it.name, unit: it.unit, onHandMilli: it.qtyMilli, perDayMilli: Math.round(perDay), daysCover: cover === null ? null : Math.round(cover * 10) / 10, reorderPointMilli: rp, suggestMilli: suggest, estCost: Math.round(suggest / 1000 * it.unitCost), priority, belowWarn };
    lines.push(line);
    const basis = `Sold ${qty(soldQty)} ${it.unit} in ${s.windowDays} days (${qty(perDay)} a day); lead time ${s.leadDays} days + safety ${s.safetyDays} + cover ${s.coverDays}.`;
    if (priority === "order_now") rec.push({ area: "stock", severity: "high", title: `${it.name}: ${it.qtyMilli <= 0 ? "out of stock" : `only ${line.daysCover} days left`}`, detail: `On hand ${qty(it.qtyMilli)} ${it.unit}${it.places ? ` (${it.places})` : ""}; delivery takes about ${s.leadDays} days.`, action: `Order about ${qty(suggest)} ${it.unit} (roughly TZS ${fmt(line.estCost)}). Create the purchase yourself; Msingi does not order.`, basis, amount: line.estCost });
    else if (priority === "order_soon") rec.push({ area: "stock", severity: "medium", title: `${it.name} is at its reorder point`, detail: `On hand ${qty(it.qtyMilli)} ${it.unit}${it.places ? ` (${it.places})` : ""}${line.daysCover !== null ? `, about ${line.daysCover} days of sales` : ""}.`, action: `Order about ${qty(suggest)} ${it.unit} (roughly TZS ${fmt(line.estCost)}).`, basis, amount: line.estCost });
    else if (priority === "slow") slowRecs.push({ area: "stock", severity: "low", title: `${it.name}: no sales in ${s.windowDays} days`, detail: `${qty(it.qtyMilli)} ${it.unit} worth about TZS ${fmt(it.qtyMilli / 1000 * it.unitCost)} is tied up.`, action: "Do not reorder. Consider a discount or returning it to the supplier.", basis, amount: Math.round(it.qtyMilli / 1000 * it.unitCost) });
  }
  if (slowRecs.length <= 3) rec.push(...slowRecs);
  else { const top = [...slowRecs].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)), tied = top.reduce((t, r) => t + (r.amount ?? 0), 0); // one summary instead of a flood
    rec.push({ area: "stock", severity: "low", title: `${slowRecs.length} items had no sales in ${s.windowDays} days`, detail: `About TZS ${fmt(tied)} is tied up. Largest: ${top.slice(0, 5).map(r => `${r.title.split(":")[0]} (TZS ${fmt(r.amount ?? 0)})`).join(", ")}.`, action: "Do not reorder these. Consider discounts, bundling with fast sellers, or returning them to the supplier.", basis: `Items with stock on hand and no sales in the last ${s.windowDays} days. Open Items, filter by stock to see them all.`, amount: tied }); }
  const rank = { order_now: 0, order_soon: 1, slow: 2, ok: 3 };
  return { lines: lines.sort((a, b) => rank[a.priority] - rank[b.priority] || b.estCost - a.estCost), recommendations: rec };
}

// ---------- 4. customer profitability ----------
/** Turns the customer profit table into things to do. Only customers with tracked cost are judged on margin. */
export function customerIntelligence(rows: CustomerProfit[]): Recommendation[] {
  const rec: Recommendation[] = [], total = rows.reduce((s, r) => s + r.revenue, 0);
  const tracked = rows.filter(r => r.trackedRevenue > 0 && r.marginPct !== null), trackedRev = tracked.reduce((s, r) => s + r.trackedRevenue, 0);
  const overall = trackedRev > 0 ? tracked.reduce((s, r) => s + (r.marginPct as number) * r.trackedRevenue, 0) / trackedRev : null;
  for (const r of tracked) {
    const basis = `Revenue ${fmt(r.revenue)}, cost ${fmt(r.cost)}, profit ${fmt(r.profit)} (${r.marginPct}%).`;
    if (r.profit < 0) rec.push({ area: "customers", severity: "high", title: `${r.name} is costing you money`, detail: `Sales of TZS ${fmt(r.revenue)} cost TZS ${fmt(r.cost)} to supply: a loss of TZS ${fmt(-r.profit)}.`, action: "Review the prices and discounts this customer gets before the next order.", basis, amount: -r.profit });
    else if (overall !== null && r.revenue >= total * 0.05 && (r.marginPct as number) < overall - 10) rec.push({ area: "customers", severity: "medium", title: `${r.name} earns a thin margin`, detail: `${r.marginPct}% against ${Math.round(overall * 10) / 10}% across customers.`, action: "Consider a price review or a volume-based discount instead of a flat one.", basis, amount: r.profit });
  }
  const top = [...rows].sort((a, b) => b.revenue - a.revenue)[0];
  if (top && total > 0 && rows.length >= 3 && top.revenue / total > 0.4) rec.push({ area: "customers", severity: "medium", title: `${top.name} is ${Math.round(top.revenue / total * 100)}% of your sales`, detail: "One customer leaving would hurt badly.", action: "Keep this relationship strong and look for two or three more regular buyers.", basis: `Revenue ${fmt(top.revenue)} of ${fmt(total)}.`, amount: top.revenue });
  return rec;
}

// ---------- 5. unusual expenses ----------
export type ExpenseEntry = { id: number; date: string; code: string; account: string; amount: number; description: string };
/** Single expense postings that are unusual for their own account: far above the account's median (robust: median + 4 x MAD), or a large amount on an account never used before. */
export function unusualExpenses(entries: ExpenseEntry[], today: string, recentDays = 30, minAbs = 50_000): Recommendation[] {
  const out: Recommendation[] = [], from = addDays(today, -recentDays), byCode = new Map<string, ExpenseEntry[]>();
  const earliest = entries.reduce((m, e) => (e.date < m ? e.date : m), today), haveHistory = earliest <= addDays(today, -90); // a young business has no "normal" to compare with: say nothing
  for (const e of entries) if (e.amount > 0) { const a = byCode.get(e.code) ?? []; a.push(e); byCode.set(e.code, a); }
  for (const [, list] of byCode) {
    const past = list.filter(e => e.date <= from), recent = list.filter(e => e.date > from && e.date <= today);
    const amts = past.map(e => e.amount), med = median(amts), mad = median(amts.map(a => Math.abs(a - med)));
    for (const e of recent) {
      const basis = `${e.account}: ${past.length} earlier entries, median ${fmt(med)}, typical spread ${fmt(mad)}.`;
      if (haveHistory && past.length === 0 && e.amount >= minAbs * 2) out.push({ area: "expenses", severity: "medium", title: `First spending on ${e.account}: TZS ${fmt(e.amount)}`, detail: `${e.date}: ${e.description || "no description"}.`, action: "Confirm this is a real, approved expense and that it is in the right account.", basis, amount: e.amount });
      else if (past.length >= 5 && e.amount >= minAbs && e.amount > med + 4 * Math.max(mad, med * 0.05)) out.push({ area: "expenses", severity: e.amount > med * 5 ? "high" : "medium", title: `Unusually large ${e.account} entry: TZS ${fmt(e.amount)}`, detail: `${e.date}: ${e.description || "no description"}. Usual entries are about TZS ${fmt(med)}.`, action: "Check the receipt or invoice. If it is correct, no action is needed; if not, ask for a reversal to be posted by an authorised person.", basis, amount: e.amount });
    }
  }
  return out.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
}

// ---------- 6. business performance alerts ----------
export type KpiInput = { today: string; thisMonth: { income: number; costOfSales: number; expenses: number } | null; prevMonth: { income: number; costOfSales: number; expenses: number } | null; receivables: number; creditSales90: number; stockOuts: number };
/** KPI alerts that the older alert list does not cover: margin movement, expense ratio, collection speed, stock-outs. Month figures must be COMPLETE months. */
export function performanceAlerts(k: KpiInput): Recommendation[] {
  const out: Recommendation[] = [], a = k.thisMonth, b = k.prevMonth;
  if (a && a.income > 0) {
    const gm = (a.income - a.costOfSales) / a.income * 100, ratio = a.expenses / a.income * 100, basis = `Income ${fmt(a.income)}, cost of sales ${fmt(a.costOfSales)}, expenses ${fmt(a.expenses)}.`;
    if (a.expenses > a.income) out.push({ area: "performance", severity: "high", title: "Expenses were higher than income last month", detail: `Expenses ${Math.round(ratio)}% of income.`, action: "List the three biggest expense accounts and decide what can be cut or delayed.", basis, amount: a.expenses - a.income });
    if (b && b.income > 0) { const pg = (b.income - b.costOfSales) / b.income * 100; if (pg - gm >= 5) out.push({ area: "performance", severity: pg - gm >= 10 ? "high" : "medium", title: `Gross margin fell from ${pg.toFixed(1)}% to ${gm.toFixed(1)}%`, detail: "Costs are rising faster than prices, or discounts are growing.", action: "Compare supplier prices with your selling prices on the top sellers.", basis, amount: Math.round((pg - gm) / 100 * a.income) }); }
  }
  if (k.creditSales90 > 0) { const dso = k.receivables / k.creditSales90 * 90; if (dso > 45) out.push({ area: "performance", severity: dso > 75 ? "high" : "medium", title: `Customers take about ${Math.round(dso)} days to pay`, detail: `TZS ${fmt(k.receivables)} is owed against TZS ${fmt(k.creditSales90)} of credit sales in 90 days.`, action: "Send statements this week and review credit terms for slow payers.", basis: "Days to collect = money owed / credit sales in 90 days x 90.", amount: k.receivables }); }
  if (k.stockOuts > 0) out.push({ area: "performance", severity: k.stockOuts >= 5 ? "high" : "medium", title: `${k.stockOuts} item${k.stockOuts === 1 ? " is" : "s are"} out of stock`, detail: "Sales are being lost while shelves are empty.", action: "See the replenishment list for quantities to order.", basis: "Items with stock tracking and a quantity of zero or less." });
  return out;
}

/** Daily totals -> complete Monday-start weeks (the current, unfinished week is left out). */
export function toWeeks(daily: Array<{ date: string; amount: number }>, today: string, maxWeeks = 12): WeekSales[] {
  const wk = (iso: string) => Math.floor((day(iso) + 3) / 7), startOf = (w: number) => new Date((w * 7 - 3) * 86400000).toISOString().slice(0, 10), cur = wk(today), m = new Map<number, number>();
  let first = Infinity; for (const d of daily) { const w = wk(d.date); if (w >= cur) continue; m.set(w, (m.get(w) ?? 0) + d.amount); first = Math.min(first, w); }
  if (!Number.isFinite(first)) return [];
  const out: WeekSales[] = []; for (let w = Math.max(first, cur - maxWeeks); w < cur; w++) out.push({ start: startOf(w), amount: m.get(w) ?? 0 });
  return out;
}

/** Reorder settings: whole days, within sensible limits. Returns the problems in plain words (empty means valid). */
export function checkReplenishSettings(s: ReplenishSettings): string[] {
  const p: string[] = [], ok = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!ok(s.leadDays, 0, 90)) p.push("Delivery time must be a whole number of days from 0 to 90.");
  if (!ok(s.safetyDays, 0, 60)) p.push("Safety days must be a whole number from 0 to 60.");
  if (!ok(s.coverDays, 0, 180)) p.push("Days of stock to buy must be a whole number from 0 to 180.");
  if (!ok(s.windowDays, 14, 365)) p.push("Sales history to look at must be from 14 to 365 days.");
  return p;
}

// ---------- 7. expiry ----------
type ExpiryLike = { rows: Array<{ name: string; batchNo: string; expiry: string | null; status: string; daysLeft: number | null; value: number; leftMilli: number }>; expiredValue: number; soonValue: number; warnDays: number };
/** Stock that has expired or will soon. Batch figures come from the batch register (earliest expiry assumed sold first). */
export function expiryRecommendations(r: ExpiryLike): Recommendation[] {
  const out: Recommendation[] = [], exp = r.rows.filter(x => x.status === "expired"), soon = r.rows.filter(x => x.status === "soon");
  const basis = "Batch register: stock on hand is assumed to be sold earliest-expiry first.";
  if (exp.length) out.push({ area: "stock", severity: "high", title: `${exp.length} expired batch${exp.length === 1 ? "" : "es"} still in stock (TZS ${fmt(r.expiredValue)})`, detail: exp.slice(0, 4).map(x => `${x.name} ${x.batchNo} (expired ${x.expiry})`).join(", ") + (exp.length > 4 ? "…" : "") + ".", action: "Take them off the shelf, ask the supplier about a return or credit, then write them off in Batches & expiry.", basis, amount: r.expiredValue });
  if (soon.length) out.push({ area: "stock", severity: "medium", title: `${soon.length} batch${soon.length === 1 ? "" : "es"} expire within ${r.warnDays} days (TZS ${fmt(r.soonValue)})`, detail: soon.slice(0, 4).map(x => `${x.name} ${x.batchNo} (${x.daysLeft} days)`).join(", ") + (soon.length > 4 ? "…" : "") + ".", action: "Move them to the front, discount or bundle them, so they sell before they expire.", basis, amount: r.soonValue });
  return out;
}

/** Turns transfer tips into recommendations. Nothing is bought and nothing is posted: the action is a stock transfer. */
export function transferRecommendations(tips: Array<{ name: string; unit: string; toName: string; toMilli: number; fromName: string; fromMilli: number; elsewhereMilli: number; suggestMilli: number }>): Recommendation[] {
  return tips.map(t => ({ area: "stock" as const, severity: (t.toMilli <= 0 ? "high" : "medium") as Severity,
    title: `${t.name}: ${t.toName} ${t.toMilli <= 0 ? "has none" : "is low"}, ${t.fromName} has ${qty(t.fromMilli)}`,
    detail: `${t.toName} holds ${qty(Math.max(0, t.toMilli))} ${t.unit}; other locations hold ${qty(t.elsewhereMilli)} ${t.unit} (most in ${t.fromName}).`,
    action: `${t.suggestMilli > 0 ? `Move about ${qty(t.suggestMilli)} ${t.unit}` : "Move some"} from ${t.fromName} to ${t.toName} on Stock locations (Move). This only moves stock: nothing needs to be bought.`,
    basis: `Sales come from ${t.toName}; its quantity is at or below the warning level while another location still holds stock.` }));
}
