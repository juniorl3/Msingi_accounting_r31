import { useEffect, useMemo, useState } from "react";
import { getInsights, getBudgetVsActual, saveBudget, getCustomerProfitability, getSupplierScores } from "./insightsDb";
import type { InsightsReport } from "./insightsDb";
import type { BudgetResult, CustomerProfit, SupplierScore, Severity } from "./insightsCalc";
import { getAccounts } from "./ledger";
import type { Account } from "./ledger";
import DateField from "./DateField";
import { localDate } from "./parties";
import { msg } from "./ui";
import { ColumnChart, PieChart } from "./Charts";
import { getIntelligence } from "./intelligenceDb";
import { saveReplenishSettings } from "./intelSettings";
import type { ReplenishSettings } from "./intelligence";
import type { IntelligenceReport } from "./intelligenceDb";
import type { Area } from "./intelligence";

type Tab = "intelligence" | "overview" | "budgets" | "customers" | "suppliers";
const SEV: Record<Severity, { label: string; bg: string; fg: string }> = { high: { label: "ACT NOW", bg: "#fff0ee", fg: "#cf695c" }, medium: { label: "WATCH", bg: "#fdf4e3", fg: "#b17a28" }, low: { label: "NOTE", bg: "#edf3ff", fg: "#5277c6" } };
const pill = (s: Severity) => <span className="pill" style={{ background: SEV[s].bg, color: SEV[s].fg, fontWeight: 700, fontSize: 9, letterSpacing: 0.8 }}>{SEV[s].label}</span>;
const sign = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n}%`);

const AREAS: Array<[string, string]> = [["cash", "Cash"], ["customers", "Customers"], ["suppliers", "Suppliers"], ["stock", "Stock"], ["budget", "Budgets"], ["exception", "Unusual items"]];
export default function Insights({ money, onNotice, version, canEdit = true }: { money: (n: number) => string; onNotice: (m: string) => void; version: number; canEdit?: boolean }) {
  const [tab, setTab] = useState<Tab>("intelligence");
  const tabs: Array<[Tab, string]> = [["intelligence", "Msingi Intelligence"], ["overview", "Overview & alerts"], ["budgets", "Budgets"], ["customers", "Profit by customer"], ["suppliers", "Supplier spend"]];
  return <>
    <div className="table-actions wrap" style={{ marginBottom: 14 }}>{tabs.map(([k, l]) => <button key={k} type="button" className={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === "intelligence" && <Intelligence money={money} onNotice={onNotice} version={version} canEdit={canEdit} />}
    {tab === "overview" && <Overview money={money} onNotice={onNotice} version={version} />}
    {tab === "budgets" && <Budgets money={money} onNotice={onNotice} version={version} />}
    {tab === "customers" && <Customers money={money} onNotice={onNotice} version={version} />}
    {tab === "suppliers" && <Suppliers money={money} onNotice={onNotice} version={version} />}
  </>;
}

type P = { money: (n: number) => string; onNotice: (m: string) => void; version: number };

function Overview({ money, onNotice, version }: P) {
  const [r, setR] = useState<InsightsReport | null>(null);
  useEffect(() => { getInsights(localDate()).then(setR).catch(e => onNotice(msg(e))); }, [version]);
  if (!r) return <section className="panel"><p>Working out your figures…</p></section>;
  const f = r.forecast;
  const sevCount = (s: Severity) => r.alerts.filter(a => a.severity === s).length;
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Alerts and exceptions</h3><p>Things that need a look, most serious first. Exceptions compare {r.examinedMonth} with the months before it.</p></div></div>
      {r.alerts.length === 0 ? <p className="green-text" style={{ fontSize: 13 }}>Nothing needs attention right now.</p> : <>
        <PieChart title="Alerts by area" unit="Alerts" slices={AREAS.map(([k, label]) => ({ label, value: r.alerts.filter(a => a.area === k).length }))} />
        <PieChart title="Alerts by priority" unit="Alerts" slices={[{ label: "Act now", value: sevCount("high"), color: "#d66c5e" }, { label: "Watch", value: sevCount("medium"), color: "#d9a441" }, { label: "Note", value: sevCount("low"), color: "#5277c6" }]} />
        <div style={{ display: "grid", gap: 8 }}>{r.alerts.map((a, i) => <div key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 12px", border: "1px solid #eef1f4", borderRadius: 8 }}>
          <div style={{ minWidth: 64 }}>{pill(a.severity)}</div><div><b style={{ fontSize: 12, color: "#243448" }}>{a.title}</b><div style={{ fontSize: 11, color: "#718094", marginTop: 3, lineHeight: 1.45 }}>{a.detail}</div></div></div>)}</div></>}
    </section>

    <section className="panel" style={{ marginTop: 17 }}>
      <div className="panel-head"><div><h3>Cash forecast, next 13 weeks</h3><p>An estimate, not a promise. Open invoices come in and open bills go out on their due dates (overdue ones in week 1); the usual cash takings and cash spending carry on at their recent average.</p></div></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 12, marginBottom: 14 }}>
        <Tile label="Cash, bank and mobile money now" value={money(r.basis.openingCash)} />
        <Tile label={`Lowest point (week ${f.lowestWeek})`} value={money(f.lowestClosing)} bad={f.lowestClosing < 0} />
        <Tile label="Cash after 13 weeks" value={money(f.endingCash)} bad={f.endingCash < 0} />
        <Tile label="Usual weekly takings / spending" value={`${money(r.basis.weeklyRunIn)} / ${money(r.basis.weeklyRunOut)}`} />
      </div>
      {r.basis.lowConfidence && <p className="red-text" style={{ fontSize: 11 }}>Only {r.basis.historyDays} day(s) of history, so the weekly takings and spending are rough. The forecast gets better after about a month of use.</p>}
      <p style={{ fontSize: 11, color: "#8995a3" }}>The usual weekly figures come from cash moved in the last 90 days outside invoice and bill payments, so a one-off such as capital put in will lift them.</p>
      <ColumnChart title="Cash at the end of each week" labels={f.weeks.map(w => `W${w.index}`)} series={[{ name: "Cash at end of week", color: "#188c79", negativeColor: "#d66c5e", values: f.weeks.map(w => w.closing) }]} money={money} />
      <div className="table-wrap"><table><thead><tr><th>WEEK</th><th>FROM</th><th className="right">CUSTOMERS PAY</th><th className="right">SUPPLIERS PAID</th><th className="right">USUAL IN − OUT</th><th className="right">CASH AT END</th></tr></thead><tbody>
        {f.weeks.map(w => <tr key={w.index}><td>{w.index}</td><td>{w.start}</td><td className="right">{money(w.collections)}</td><td className="right">{money(w.supplierPayments)}</td><td className="right">{money(w.runIn - w.runOut)}</td>
          <td className={"right amount " + (w.closing < 0 ? "expense" : "")}>{money(w.closing)}</td>
        </tr>)}
      </tbody></table></div>
    </section>

    <section className="panel" style={{ marginTop: 17 }}>
      <div className="panel-head"><div><h3>Trend, last 12 months</h3><p>{r.direction === "up" ? "Income is rising" : r.direction === "down" ? "Income is falling" : "Income is steady"}{r.directionChangePct !== null ? ` (${sign(r.directionChangePct)} for the last 3 whole months against the 3 before)` : " (not enough months yet to compare)"}.</p></div></div>
      <ColumnChart title="Income and expenses by month" labels={r.trend.map(t => t.month.slice(2))} series={[{ name: "Income", color: "#188c79", values: r.trend.map(t => t.income) }, { name: "Expenses", color: "#d66c5e", values: r.trend.map(t => t.expenses) }, { name: "Profit", color: "#4a7fc1", negativeColor: "#b4483a", values: r.trend.map(t => t.netProfit) }]} money={money} />
      <div className="table-wrap"><table><thead><tr><th>MONTH</th><th className="right">INCOME</th><th className="right">VS LAST MONTH</th><th className="right">3-MONTH AVERAGE</th><th className="right">EXPENSES</th><th className="right">PROFIT</th><th className="right">GROSS MARGIN</th></tr></thead><tbody>
        {r.trend.map(t => <tr key={t.month}><td className="description">{t.month}</td><td className="right">{money(t.income)}</td>
          <td className={"right " + ((t.incomeChangePct ?? 0) < 0 ? "red-text" : "green-text")}>{sign(t.incomeChangePct)}</td><td className="right">{t.incomeAvg3 === null ? "—" : money(t.incomeAvg3)}</td>
          <td className="right">{money(t.expenses)}</td><td className={"right amount " + (t.netProfit < 0 ? "expense" : "income")}>{money(t.netProfit)}</td><td className="right">{t.grossMarginPct === null ? "—" : `${t.grossMarginPct}%`}</td>
        </tr>)}
      </tbody></table></div>
      <p style={{ fontSize: 11, color: "#8995a3", marginTop: 8 }}>Green is income, red is expenses. The current month is not finished, so judge it against the months above, not against a full month.</p>
    </section>
  </>;
}

const Tile = ({ label, value, bad }: { label: string; value: string; bad?: boolean }) => <div style={{ border: "1px solid #eef1f4", borderRadius: 10, padding: "12px 14px" }}><div style={{ fontSize: 10, color: "#718094" }}>{label}</div><div className={bad ? "red-text" : ""} style={{ font: "700 16px var(--ui)", marginTop: 5, color: bad ? undefined : "#243448" }}>{value}</div></div>;

function Budgets({ money, onNotice, version }: P) {
  const [month, setMonth] = useState(localDate().slice(0, 7)), [rows, setRows] = useState<BudgetResult[]>([]), [accounts, setAccounts] = useState<Account[]>([]);
  const [code, setCode] = useState(""), [from, setFrom] = useState(localDate().slice(0, 7)), [to, setTo] = useState(localDate().slice(0, 7)), [amount, setAmount] = useState(""), [busy, setBusy] = useState(false), [tick, setTick] = useState(0);
  useEffect(() => { getAccounts().then(a => setAccounts(a.filter(x => x.account_type === "income" || x.account_type === "expense"))).catch(e => onNotice(msg(e))); }, []);
  useEffect(() => { getBudgetVsActual(month).then(setRows).catch(e => onNotice(msg(e))); }, [month, version, tick]);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try { await saveBudget(code, from, to, Number(amount.replace(/,/g, "")) || 0); onNotice(Number(amount) === 0 ? "Budget removed." : "Budget saved."); setTick(t => t + 1); } catch (err) { onNotice(msg(err)); }
    setBusy(false);
  }
  const label: Record<string, [string, string]> = { ok: ["On track", ""], watch: ["90% used", "#b17a28"], over: ["Over budget", "#cf695c"], met: ["Target met", "#15936e"], below: ["Below target", "#b17a28"] };
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Budget against actual</h3><p>Expenses should stay under their budget; income should reach its target. Actuals come straight from the ledger.</p></div>
        <label className="filter-date">Month<input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label></div>
      {rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No budgets for {month}. Set one below.</p> : <>
        <ColumnChart title="Budget against actual" labels={rows.map(b => b.code)} series={[{ name: "Budget", color: "#5277c6", values: rows.map(b => b.budget) }, { name: "Actual", color: "#188c79", values: rows.map(b => b.actual) }]} money={money} />
        <div className="table-wrap"><table><thead><tr><th>ACCOUNT</th><th className="right">BUDGET</th><th className="right">ACTUAL</th><th className="right">LEFT / (OVER)</th><th className="right">USED</th><th>STATUS</th></tr></thead><tbody>
          {rows.map(b => <tr key={b.code}><td className="description">{b.code} {b.name}<small style={{ display: "block", fontWeight: 400, color: "#9aa5b2" }}>{b.type === "income" ? "Income target" : "Expense limit"}</small></td><td className="right">{money(b.budget)}</td><td className="right">{money(b.actual)}</td>
            <td className={"right " + (b.variance < 0 ? "red-text" : "green-text")}>{b.type === "income" ? (b.variance >= 0 ? `+${money(b.variance)}` : money(b.variance)) : money(b.variance)}</td><td className="right">{b.usedPct === null ? "—" : `${b.usedPct}%`}</td><td style={{ color: label[b.status][1] || undefined, fontWeight: 600 }}>{label[b.status][0]}</td></tr>)}
        </tbody></table></div></>}
    </section>
    <section className="panel" style={{ marginTop: 17 }}>
      <div className="panel-head"><div><h3>Set a budget</h3><p>One amount, applied to every month in the range. Setting 0 removes the budget for those months.</p></div></div>
      <form onSubmit={save} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: "0 14px", alignItems: "end" }}>
        <label>Account<select value={code} onChange={e => setCode(e.target.value)} required><option value="">Choose account</option>{accounts.map(a => <option key={a.code} value={a.code}>{a.code} {a.name} ({a.account_type})</option>)}</select></label>
        <label>From month<input type="month" value={from} onChange={e => setFrom(e.target.value)} required /></label>
        <label>To month<input type="month" value={to} onChange={e => setTo(e.target.value)} required /></label>
        <label>Amount per month (TZS)<input inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} required /></label>
        <div><button className="primary" disabled={busy || !code} style={{ marginTop: 18 }}>{busy ? "Saving…" : "Save budget"}</button></div>
      </form>
    </section>
  </>;
}

function Customers({ money, onNotice, version }: P) {
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`), [to, setTo] = useState(localDate()), [rows, setRows] = useState<CustomerProfit[] | null>(null);
  useEffect(() => { getCustomerProfitability(from, to).then(setRows).catch(e => onNotice(msg(e))); }, [from, to, version]);
  const tot = useMemo(() => (rows ?? []).reduce((a, r) => ({ rev: a.rev + r.revenue, cost: a.cost + r.cost, profit: a.profit + r.profit, owed: a.owed + r.outstanding }), { rev: 0, cost: 0, profit: 0, owed: 0 }), [rows]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Profit by customer</h3><p>Sales on credit (invoices), before VAT. Cost is the stock cost of what the customer bought. Invoices not raised from a stock sale show "cost not tracked" and are left out of the margin. Returns are not netted off.</p></div>
      <div className="table-actions wrap"><label className="filter-date">From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="filter-date">To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div></div>
    {!rows ? <p>Loading…</p> : rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No customer invoices in this period. Sales paid at the till are not tied to a customer.</p> : <>
      <PieChart title="Share of sales by customer" unit="Sales" money={money} slices={rows.map(r => ({ label: r.name, value: r.revenue }))} />
      <ColumnChart title="Sales and profit by customer" labels={rows.slice(0, 8).map(r => r.name)} series={[{ name: "Sales", color: "#5277c6", values: rows.slice(0, 8).map(r => r.revenue) }, { name: "Profit", color: "#188c79", negativeColor: "#d66c5e", values: rows.slice(0, 8).map(r => r.profit) }]} money={money} />
      <div className="table-wrap"><table><thead><tr><th>CUSTOMER</th><th className="right">INVOICES</th><th className="right">SALES</th><th className="right">COST</th><th className="right">PROFIT</th><th className="right">MARGIN</th><th className="right">STILL OWES</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.customerId}><td className="description">{r.name}{r.untrackedRevenue > 0 && <small style={{ display: "block", fontWeight: 400, color: "#9aa5b2" }}>Cost not tracked on {money(r.untrackedRevenue)}</small>}</td><td className="right">{r.invoices}</td><td className="right">{money(r.revenue)}</td><td className="right">{money(r.cost)}</td>
          <td className={"right amount " + (r.profit < 0 ? "expense" : "income")}>{money(r.profit)}</td><td className="right">{r.marginPct === null ? "—" : `${r.marginPct}%`}</td><td className="right">{money(r.outstanding)}</td></tr>)}
        <tr><td className="description">Total</td><td /><td className="right amount">{money(tot.rev)}</td><td className="right amount">{money(tot.cost)}</td><td className="right amount">{money(tot.profit)}</td><td /><td className="right amount">{money(tot.owed)}</td></tr>
      </tbody></table></div></>}
  </section>;
}

function Suppliers({ money, onNotice, version }: P) {
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`), [to, setTo] = useState(localDate()), [rows, setRows] = useState<SupplierScore[] | null>(null);
  useEffect(() => { getSupplierScores(from, to).then(setRows).catch(e => onNotice(msg(e))); }, [from, to, version]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Supplier spend and payment record</h3><p>Bills dated in the period. "Returned" is credit from debit notes. Average days to pay counts payments only, weighted by amount.</p></div>
      <div className="table-actions wrap"><label className="filter-date">From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="filter-date">To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div></div>
    {!rows ? <p>Loading…</p> : rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No supplier bills in this period.</p> : <>
      <PieChart title="Share of spend by supplier" unit="Billed" money={money} slices={rows.map(r => ({ label: r.name, value: r.billed }))} />
      <div className="table-wrap"><table><thead><tr><th>SUPPLIER</th><th className="right">BILLS</th><th className="right">BILLED</th><th className="right">RETURNED</th><th className="right">PAID</th><th className="right">OWED</th><th className="right">OVERDUE</th><th className="right">AVG DAYS TO PAY</th><th className="right">SHARE OF SPEND</th><th>LAST BILL</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.supplierId}><td className="description">{r.name}</td><td className="right">{r.bills}</td><td className="right">{money(r.billed)}</td><td className="right">{r.returned ? money(r.returned) : "—"}</td><td className="right">{money(r.paid)}</td><td className="right">{money(r.outstanding)}</td>
          <td className={"right " + (r.overdue > 0 ? "red-text" : "")}>{r.overdue ? money(r.overdue) : "—"}</td><td className="right">{r.avgDaysToPay === null ? "—" : r.avgDaysToPay}</td><td className="right">{r.sharePct}%</td><td>{r.lastBill}</td></tr>)}
      </tbody></table></div></>}
  </section>;
}

const AREA: Record<Area, string> = { cash: "Cash", sales: "Sales", stock: "Stock", customers: "Customers", expenses: "Expenses", performance: "Performance" };
function Intelligence({ money, onNotice, version, canEdit }: P & { canEdit: boolean }) {
  const [r, setR] = useState<IntelligenceReport | null>(null), [area, setArea] = useState<Area | "all">("all"), [st, setSt] = useState<ReplenishSettings | null>(null), [reload, setReload] = useState(0), [all, setAll] = useState(false);
  useEffect(() => { getIntelligence(localDate()).then(x => { setR(x); setSt(x.settings); }).catch(e => onNotice(msg(e))); }, [version, reload]);
  if (!r) return <section className="panel"><p>Working out your figures…</p></section>;
  const recs = r.recommendations.filter(x => area === "all" || x.area === area), f = r.cash, show = (a: Area) => area === "all" || area === a, LIMIT = 8, shown = all ? recs : recs.slice(0, LIMIT), count = (a: Area | "all") => r.recommendations.filter(x => a === "all" || x.area === a).length;
  const todo = r.replenish.filter(l => l.priority === "order_now" || l.priority === "order_soon");
  const lowNoDemand = r.replenish.filter(l => l.belowWarn && l.priority !== "order_now" && l.priority !== "order_soon").length; // under the Stock page warn level but not selling
  return <>
    <div className="note" role="note" style={{ margin: "0 0 14px" }}><b>Recommendations only</b><span>{r.note}</span></div>
    <section className="panel">
      <div className="panel-head"><div><h3>What to do next</h3><p>{r.recommendations.length ? `${r.recommendations.length} suggestions, most serious first. Open "How this was worked out" to see the numbers behind each one.` : "Nothing needs attention right now."}</p></div></div>
      <div className="table-actions wrap" style={{ marginBottom: 10 }}>{(["all", "cash", "sales", "stock", "customers", "expenses", "performance"] as const).map(a => <button key={a} type="button" className={area === a ? "primary" : "secondary"} onClick={() => setArea(a)}>{a === "all" ? "All" : AREA[a]} ({count(a)})</button>)}</div>
      {recs.length === 0 && <p className="green-text" style={{ fontSize: 13 }}>Nothing to act on in {area === "all" ? "any area" : AREA[area as Area]} right now.</p>}
      {shown.map((x, i) => <div key={i} style={{ padding: "10px 0", borderTop: "1px solid #e3e8ef" }}>
        {pill(x.severity)} <b style={{ marginLeft: 8 }}>{x.title}</b> <span className="muted" style={{ fontSize: 11, marginLeft: 6 }}>{AREA[x.area]}</span>
        <div style={{ fontSize: 13, marginTop: 4 }}>{x.detail}</div><div style={{ fontSize: 13, marginTop: 2 }}><b>Suggested:</b> {x.action}</div>
        <details style={{ fontSize: 12, marginTop: 4 }}><summary>How this was worked out</summary>{x.basis}</details></div>)}
      {recs.length > LIMIT && <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${recs.length}`}</button>}
    </section>
    {show("cash") && <section className="panel">
      <div className="panel-head"><div><h3>Cash over the next 13 weeks</h3><p>Plan against a cautious case where customers pay 14 days late and takings are 20% lower.</p></div></div>
      <ColumnChart title="Closing cash by week" labels={f.base.weeks.map(w => `W${w.index}`)} series={[{ name: "Plan", color: "#4a90b8", values: f.base.weeks.map(w => w.closing) }, { name: "Cautious", color: "#d9a441", values: f.cautious.weeks.map(w => w.closing) }]} money={money} />
    </section>}
    {show("sales") && (r.sales ? <section className="panel">
      <div className="panel-head"><div><h3>Sales forecast</h3><p>Next 4 weeks. Method: {r.sales.method}. Confidence: {r.sales.confidence}.</p></div></div>
      <ColumnChart title="Weekly sales: recent and expected" labels={[...r.salesWeeks.slice(-6).map(w => w.start.slice(5)), ...r.sales.weeks.map(w => w.start.slice(5))]} series={[{ name: "Sales", color: "#4a90b8", values: [...r.salesWeeks.slice(-6).map(w => w.amount), ...r.sales.weeks.map(() => 0)] }, { name: "Expected", color: "#8fb9d6", values: [...r.salesWeeks.slice(-6).map(() => 0), ...r.sales.weeks.map(w => w.expected)] }]} money={money} />
      <p className="muted" style={{ fontSize: 12 }}>Likely range per week: {r.sales.weeks.map(w => `${money(w.low)}–${money(w.high)}`).join("  ·  ")}</p>
    </section> : <section className="panel"><p className="muted">Sales forecasting needs at least 6 complete weeks of sales.</p></section>)}
    {show("stock") && <section className="panel">
      <div className="panel-head"><div><h3>Stock to reorder</h3><p>Based on the last {r.settings.windowDays} days of sales (returns taken off), a {r.settings.leadDays}-day delivery time and {r.settings.safetyDays} days of safety stock. Prepare your purchase from these numbers; Msingi does not order.</p></div></div>
      {todo.length === 0 ? <p className="green-text" style={{ fontSize: 13 }}>No items need reordering.</p> : <div className="table-wrap"><table><thead><tr><th>Item</th><th className="right">On hand</th><th className="right">Sold a day</th><th className="right">Days left</th><th className="right">Suggested order</th><th className="right">Est. cost</th><th>Priority</th></tr></thead><tbody>
        {todo.map(l => <tr key={l.itemId}><td>{l.name}</td><td className="right">{(l.onHandMilli / 1000).toLocaleString()} {l.unit}</td><td className="right">{(l.perDayMilli / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td className="right">{l.daysCover ?? "—"}</td><td className="right">{(l.suggestMilli / 1000).toLocaleString()} {l.unit}</td><td className="right">{money(l.estCost)}</td><td>{l.priority === "order_now" ? "Order now" : "Order soon"}</td></tr>)}</tbody></table></div>}
      {lowNoDemand > 0 && <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>{lowNoDemand} item{lowNoDemand === 1 ? " is" : "s are"} under the warn level set on the Stock page but {lowNoDemand === 1 ? "has" : "have"} not sold in the last {r.settings.windowDays} days, so no order is suggested. This list follows what actually sells.</p>}
    </section>}
    {show("stock") && st && <section className="panel">
      <div className="panel-head"><div><h3>Reorder settings</h3><p>Change these to match how your suppliers deliver. They only change the suggestions, never your stock or books.</p></div></div>
      <form className="form-grid" onSubmit={async e => { e.preventDefault(); try { await saveReplenishSettings(st); onNotice("Reorder settings saved."); setReload(x => x + 1); } catch (er) { onNotice(msg(er)); } }}>
        {([["leadDays", "Delivery time (days)"], ["safetyDays", "Safety stock (days of sales)"], ["coverDays", "Stock to buy (days of sales)"], ["windowDays", "Sales history used (days)"]] as const).map(([k, l]) => <label key={k}>{l}<input type="number" min={0} disabled={!canEdit} value={st[k]} onChange={e => setSt({ ...st, [k]: Number(e.target.value) })} /></label>)}
        {canEdit ? <button className="primary" type="submit">Save settings</button> : <span className="muted">Your account can view these but not change them.</span>}
      </form>
    </section>}
  </>;
}
