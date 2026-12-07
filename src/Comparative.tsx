import { Fragment, useEffect, useState } from "react";
import DateField from "./DateField";
import { getBalanceSheet, getIncomeStatement } from "./ledger";
import { compareBalance, compareIncome, comparisonPeriod, changeText } from "./statementCompare";
import type { Basis, CompSection, ComparativeBalance, ComparativeIncome } from "./statementCompare";
import { localDate } from "./parties";
import { msg } from "./ui";

type P = { money: (n: number) => string; onNotice: (m: string) => void; version: number };
type Data = { kind: "income" | "balance"; cur: string; prev: string; income?: ComparativeIncome; balance?: ComparativeBalance };

export default function Comparative({ money, onNotice, version }: P) {
  const today = localDate(), [kind, setKind] = useState<"income" | "balance">("income"), [from, setFrom] = useState(`${today.slice(0, 8)}01`), [to, setTo] = useState(today);
  const [basis, setBasis] = useState<Basis>("previous"), [cFrom, setCFrom] = useState(""), [cTo, setCTo] = useState(""), [d, setD] = useState<Data | null>(null);
  useEffect(() => {
    (async () => {
      try {
        if (!from || !to || from > to) return;
        const p = basis === "custom" ? { from: cFrom, to: cTo } : comparisonPeriod(from, to, basis);
        if (!p.from || !p.to || p.from > p.to) { setD(null); return; }
        if (kind === "income") setD({ kind, cur: `${from} to ${to}`, prev: `${p.from} to ${p.to}`, income: compareIncome(await getIncomeStatement(from, to), await getIncomeStatement(p.from, p.to)) });
        else setD({ kind, cur: `at ${to}`, prev: `at ${p.to}`, balance: compareBalance(await getBalanceSheet(to), await getBalanceSheet(p.to)) });
      } catch (e) { onNotice(msg(e)); }
    })();
  }, [kind, from, to, basis, cFrom, cTo, version]);
  const tone = (s: { change: number; upIsGood: boolean }) => (s.change === 0 ? "" : (s.change > 0) === s.upIsGood ? "green-text" : "red-text");
  const Block = ({ s, total = true }: { s: CompSection; total?: boolean }) => <>
    {s.rows.map(r => <tr key={s.title + r.code + r.name}><td>{r.code ? `${r.code} · ` : ""}{r.name}</td><td className="right">{money(r.current)}</td><td className="right">{money(r.previous)}</td><td className={"right " + tone({ change: r.change, upIsGood: s.upIsGood })}>{r.change === 0 ? "—" : money(r.change)}</td><td className="right">{r.pct === null ? (r.change === 0 ? "—" : "new") : `${r.pct}%`}</td></tr>)}
    {total && <tr style={{ fontWeight: 700, background: "#f4f7fa" }}><td>{s.rows.length ? `Total ${s.title.toLowerCase()}` : s.title}</td><td className="right">{money(s.current)}</td><td className="right">{money(s.previous)}</td><td className={"right " + tone(s)}>{s.change === 0 ? "—" : money(s.change)}</td><td className="right">{s.pct === null ? (s.change === 0 ? "—" : "new") : `${s.pct}%`}</td></tr>}
  </>;
  const head = (a: string, b: string) => <thead><tr><th>Account</th><th className="right">{a}</th><th className="right">{b}</th><th className="right">Change</th><th className="right">%</th></tr></thead>;
  const summary = (s: CompSection) => <li key={s.title}>{s.title}: <b className={tone(s)}>{changeText(s, money)}</b></li>;
  return <>
    <section className="panel report-controls">
      <div className="panel-head"><div><h3>Comparative statements</h3><p>The same statements as Financial reports, side by side with an earlier period. Every figure comes from posted journals; nothing is recalculated separately.</p></div></div>
      <div className="table-actions wrap">
        {(["income", "balance"] as const).map(k => <button key={k} type="button" className={kind === k ? "primary" : "secondary"} onClick={() => setKind(k)}>{k === "income" ? "Income statement" : "Balance sheet"}</button>)}
        {kind === "income" && <label className="filter-date">From <DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>}
        <label className="filter-date">{kind === "income" ? "To" : "As at"} <DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <label className="filter-date">Compare with <select value={basis} onChange={e => setBasis(e.target.value as Basis)}><option value="previous">{kind === "income" ? "Previous period of the same length" : "One period earlier"}</option><option value="last_year">Same dates last year</option><option value="custom">Choose dates</option></select></label>
        {basis === "custom" && <>{kind === "income" && <label className="filter-date">Earlier from <DateField type="date" value={cFrom} onChange={e => setCFrom(e.target.value)} /></label>}<label className="filter-date">Earlier {kind === "income" ? "to" : "as at"} <DateField type="date" value={cTo} onChange={e => setCTo(e.target.value)} /></label></>}
      </div>
    </section>
    {!d && <section className="panel"><p className="muted">Choose the dates to compare.</p></section>}
    {d?.income && <section className="panel">
      <div className="panel-head"><div><h3>Income statement</h3><p>{d.cur} compared with {d.prev}</p></div></div>
      <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: 13 }}>{[d.income.sections[0], d.income.gross, d.income.net].map(summary)}</ul>
      <div className="table-wrap"><table>{head("This period", "Earlier period")}<tbody>
        <Block s={d.income.sections[0]} /><Block s={d.income.sections[1]} /><Block s={d.income.gross} /><Block s={d.income.sections[2]} /><Block s={d.income.net} />
      </tbody></table></div>
    </section>}
    {d?.balance && <section className="panel">
      <div className="panel-head"><div><h3>Balance sheet</h3><p>{d.cur} compared with {d.prev}</p></div></div>
      {(!d.balance.balancedNow || !d.balance.balancedBefore) && <div className="balance-flag bad">One of the two balance sheets is out of balance. Check the integrity checks in Financial reports before relying on this comparison.</div>}
      <div className="table-wrap"><table>{head("This date", "Earlier date")}<tbody>{d.balance.sections.map(s => <Fragment key={s.title}><Block s={s} /></Fragment>)}</tbody></table></div>
    </section>}
  </>;
}
