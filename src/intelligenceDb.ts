// Msingi Intelligence queries. READ-ONLY by design: this file contains only SELECT statements and no import of any posting function.
// (tests/e2e/intelligence.test.ts runs it against a view-only database to prove nothing is written.)
import { db } from "./db.ts";
import { NOT_CLOSING } from "./ledger.ts";
import { getActiveBusiness } from "./business.ts";
import { getDocuments } from "./parties.ts";
import { getInsights, getCustomerProfitability } from "./insightsDb.ts";
import { getReplenishSettings } from "./intelSettings.ts";
import { getExpiryReport } from "./batchDb.ts";
import { getLocationReport, initialiseLocations } from "./locationDb.ts";
import { transferTips } from "./locationRules.ts";
import { cashIntelligence, customerIntelligence, expiryRecommendations, monthPace, seasonalFactor, performanceAlerts, replenishment, salesForecast, transferRecommendations, sortRecs, toWeeks, unusualExpenses } from "./intelligence.ts";
import type { ReplenishSettings, CashScenarios, ExpenseEntry, ReplenishLine, Recommendation, SalesForecast, StockFact, WeekSales } from "./intelligence.ts";

const dayNumber = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
const addDays = (iso: string, n: number) => new Date((dayNumber(iso) + n) * 86400000).toISOString().slice(0, 10);
const prevMonthOf = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); };

export type IntelligenceReport = { asOf: string; settings: ReplenishSettings; cash: CashScenarios; salesWeeks: WeekSales[]; sales: SalesForecast | null; replenish: ReplenishLine[]; recommendations: Recommendation[]; note: string };
export const INTELLIGENCE_NOTE = "These are recommendations worked out from your books with fixed rules. Msingi never posts, orders or changes anything from this page; a person decides and acts.";

export async function getIntelligence(today: string): Promise<IntelligenceReport> {
  const d = await db(), biz = await getActiveBusiness(), base = await getInsights(today);
  const daily = (await d.select<Array<{ date: string; amount: number }>>(
    `SELECT j.entry_date date,COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) amount FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id
     WHERE j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND a.account_type='income' AND j.entry_date>=? AND j.entry_date<=? GROUP BY j.entry_date`, [addDays(today, -100), today])).map(r => ({ date: r.date, amount: Number(r.amount) }));
  const cfg = await getReplenishSettings();
  const monthlyRows = await d.select<Array<{ m: string; v: number }>>(`SELECT strftime('%Y-%m',j.entry_date) m,COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) v FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id WHERE j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND a.account_type='income' AND j.entry_date>=? AND j.entry_date<=? GROUP BY m`, [`${new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 17, 1)).toISOString().slice(0, 7)}-01`, today]);
  const monthly: Record<string, number> = Object.fromEntries(monthlyRows.map(r => [r.m, Number(r.v)]));
  const salesWeeks = toWeeks(daily, today), sales = salesForecast(salesWeeks, 4, ws => seasonalFactor(monthly, today, ws.slice(0, 7)));
  const monthStart = `${today.slice(0, 7)}-01`, dom = Number(today.slice(8, 10)), pm = prevMonthOf(today.slice(0, 7));
  const prevDays = new Date(Date.UTC(Number(pm.slice(0, 4)), Number(pm.slice(5, 7)), 0)).getUTCDate(), cmp = Math.min(dom, prevDays), cmpDay = `${today.slice(0, 7)}-${String(cmp).padStart(2, "0")}`;
  const mtd = daily.filter(x => x.date >= monthStart && x.date <= cmpDay).reduce((s, x) => s + x.amount, 0);
  const prevSame = Number((await d.select<Array<{ v: number }>>(`SELECT COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) v FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id WHERE j.status IN ('posted','reversed') AND ${NOT_CLOSING} AND a.account_type='income' AND j.entry_date>=? AND j.entry_date<=?`, [`${pm}-01`, `${pm}-${String(cmp).padStart(2, "0")}`]))[0]?.v ?? 0);

  const invoices = (await getDocuments({ docType: "invoice" })).filter(x => x.status === "open" && x.outstanding_tzs > 0);
  const big = invoices.filter(x => x.due_date <= today).sort((a, b) => b.outstanding_tzs - a.outstanding_tzs).map(x => ({ name: x.party_name, outstanding: x.outstanding_tzs, dueDate: x.due_date }));
  const bills = (await getDocuments({ docType: "bill" })).filter(x => x.status === "open" && x.outstanding_tzs > 0);
  const cash = cashIntelligence({ today, openingCash: base.basis.openingCash, receivables: invoices.map(x => ({ dueDate: x.due_date, outstanding: x.outstanding_tzs })), payables: bills.map(x => ({ dueDate: x.due_date, outstanding: x.outstanding_tzs })), weeklyRunIn: base.basis.weeklyRunIn, weeklyRunOut: base.basis.weeklyRunOut }, big);

  const items = await d.select<Array<{ id: number; name: string; unit: string; qty_milli: number; value_tzs: number; reorder_milli: number }>>("SELECT id,name,unit,qty_milli,value_tzs,reorder_milli FROM items WHERE business_id=? AND kind='stock' AND is_active=1", [biz.id]);
  const sold = await d.select<Array<{ item_id: number; date: string; q: number }>>(`SELECT l.item_id,e.event_date date,SUM(l.qty_milli) q FROM sale_lines l JOIN stock_events e ON e.id=l.event_id WHERE e.business_id=? AND e.kind='sale' AND e.voided=0 AND e.event_date>? AND e.event_date<=? GROUP BY l.item_id,e.event_date`, [biz.id, addDays(today, -cfg.windowDays), today]);
  const returned = await d.select<Array<{ item_id: number; date: string; q: number }>>(`SELECT l.item_id,re.event_date date,SUM(r.qty_milli) q FROM sale_returns r JOIN sale_lines l ON l.id=r.sale_line_id JOIN stock_events re ON re.id=r.return_event_id WHERE re.business_id=? AND re.voided=0 AND re.event_date>? AND re.event_date<=? GROUP BY l.item_id,re.event_date`, [biz.id, addDays(today, -cfg.windowDays), today]);
  for (const r of returned) sold.push({ item_id: r.item_id, date: r.date, q: -Number(r.q) }); // returned goods are not demand
  const soldBy = new Map<number, Array<{ date: string; qtyMilli: number }>>(); for (const s of sold) { const a = soldBy.get(s.item_id) ?? []; a.push({ date: s.date, qtyMilli: Number(s.q) }); soldBy.set(s.item_id, a); }
  const facts: StockFact[] = items.map(i => ({ itemId: i.id, name: i.name, unit: i.unit, qtyMilli: Number(i.qty_milli), unitCost: Number(i.qty_milli) > 0 ? Math.round(Number(i.value_tzs) / (Number(i.qty_milli) / 1000)) : 0, reorderMilli: Number(i.reorder_milli), sold: soldBy.get(i.id) ?? [] }));
  // Several locations: say where the stock is, and flag a shop that is short while another place still has stock (a transfer, not a purchase).
  let moveRecs: Recommendation[] = [];
  try {
    await initialiseLocations(); const lr = await getLocationReport();
    if (lr.locations.length > 1) {
      const by = new Map(lr.split.map(x => [x.itemId, x]));
      for (const f of facts) { const x = by.get(f.itemId); if (x) f.places = lr.locations.filter(l => (x.byLocation[l.id] ?? 0) > 0).map(l => `${l.name} ${(x.byLocation[l.id] / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })}`).join(", "); }
      moveRecs = transferRecommendations(transferTips(lr.split, lr.locations, Object.fromEntries(facts.map(f => [f.itemId, f.reorderMilli]))));
    }
  } catch { /* locations are optional */ }
  const rep = replenishment(facts, today, cfg);

  const cust = customerIntelligence(await getCustomerProfitability(addDays(today, -90), today));
  const exp = (await d.select<ExpenseEntry[]>(`SELECT l.id,j.entry_date date,a.code,a.name account,(l.debit_tzs-l.credit_tzs) amount,j.description FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id JOIN accounts a ON a.id=l.account_id
     WHERE j.status='posted' AND ${NOT_CLOSING} AND a.account_type='expense' AND a.code NOT LIKE '5%' AND j.entry_date>=? AND j.entry_date<=?`, [addDays(today, -180), today])).map(e => ({ ...e, amount: Number(e.amount) }));
  const unusual = unusualExpenses(exp, today);

  const m = (month: string) => { const t = base.trend.find(x => x.month === month); return t ? { income: t.income, costOfSales: t.costOfSales, expenses: t.expenses } : null; };
  const credit90 = (await getDocuments({ docType: "invoice" })).filter(x => x.status !== "void" && x.doc_date >= addDays(today, -90)).reduce((s, x) => s + x.total_tzs, 0);
  const perf = [...performanceAlerts({ today, thisMonth: m(base.examinedMonth), prevMonth: m(prevMonthOf(base.examinedMonth)), receivables: base.basis.openInvoices, creditSales90: credit90, stockOuts: facts.filter(f => f.qtyMilli <= 0).length }), ...(monthPace(`${today.slice(0, 7)}-${String(cmp).padStart(2, "0")}`, mtd, prevSame) ? [monthPace(`${today.slice(0, 7)}-${String(cmp).padStart(2, "0")}`, mtd, prevSame) as Recommendation] : [])];

  let expiry: Recommendation[] = []; try { expiry = expiryRecommendations(await getExpiryReport(today)); } catch { /* the batch register does not exist yet */ }
  return { asOf: today, settings: cfg, cash, salesWeeks, sales, replenish: rep.lines, note: INTELLIGENCE_NOTE,
    recommendations: sortRecs([...cash.recommendations, ...(sales?.recommendations ?? []), ...rep.recommendations, ...moveRecs, ...expiry, ...cust, ...unusual, ...perf]) };
}
