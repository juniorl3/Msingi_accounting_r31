import { useEffect, useMemo, useState } from "react";
import DateField from "./DateField";
import { loadAuditEvents } from "./auditPlusDb";
import { DEFAULT_RULES, areaOf, eventsCsv, filterEvents, findExceptions, labelOf, summariseByUser } from "./auditPlus";
import type { AuditEvent, Exception } from "./auditPlus";
import { addDays, localDate } from "./parties";
import { msg } from "./ui";

type P = { money: (n: number) => string; onNotice: (m: string) => void; version: number };
type Tab = "exceptions" | "people" | "events";
const COLOR = { high: "#cf695c", medium: "#b7791f", low: "#59697a" } as const;

export default function AuditPlus({ money, onNotice, version }: P) {
  const [from, setFrom] = useState(addDays(localDate(), -6)), [to, setTo] = useState(localDate()), [tab, setTab] = useState<Tab>("exceptions");
  const [ev, setEv] = useState<AuditEvent[]>([]), [users, setUsers] = useState<Array<{ id: number; name: string }>>([]), [cut, setCut] = useState(false), [busy, setBusy] = useState(false);
  const [user, setUser] = useState(0), [area, setArea] = useState(""), [kind, setKind] = useState(""), [text, setText] = useState(""), [min, setMin] = useState(""), [open, setOpen] = useState<string>("");
  async function load() { setBusy(true); try { const r = await loadAuditEvents(from, to); setEv(r.events); setUsers(r.users); setCut(r.truncated); } catch (e) { onNotice(msg(e)); } setBusy(false); }
  useEffect(() => { void load(); }, [version]);
  const shown = useMemo(() => filterEvents(ev, { users: user ? [user] : undefined, areas: area ? [area] : undefined, kinds: kind ? [kind] : undefined, text, minAmount: Number(min.replace(/\D/g, "")) || 0 }), [ev, user, area, kind, text, min]);
  const exceptions = useMemo(() => findExceptions(ev, DEFAULT_RULES), [ev]), people = useMemo(() => summariseByUser(ev), [ev]);
  const areas: string[] = Array.from(new Set<string>(ev.map(e => e.area))).sort(), kinds: string[] = Array.from(new Set<string>(ev.map(e => e.kind))).sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  const csv = (list: AuditEvent[]) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([eventsCsv(list)], { type: "text/csv;charset=utf-8" })); a.download = `msingi-audit-${from}-to-${to}.csv`; a.click(); URL.revokeObjectURL(a.href); };
  const table = (list: AuditEvent[]) => <div className="table-wrap"><table><thead><tr><th>Time</th><th>Event</th><th>User</th><th>Approved by</th><th>Reference</th><th className="right">Amount</th><th>Details</th></tr></thead><tbody>
    {list.slice(0, 500).map(e => <tr key={e.key}><td>{e.at}</td><td>{labelOf(e.kind)}</td><td>{e.user || "—"}</td><td>{e.approver}</td><td>{e.ref}</td><td className="right">{e.amount ? money(e.amount) : ""}</td><td>{e.text}</td></tr>)}
    {!list.length && <tr><td colSpan={7} className="muted">Nothing matches.</td></tr>}</tbody></table></div>;
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Audit reports</h3><p>Everything done at the till and in the books, with the person who did it. Exceptions are flagged by fixed rules so you know where to look first. A flag is a reason to check, not a finding of wrongdoing.</p></div></div>
      <div className="table-actions wrap" style={{ alignItems: "flex-end" }}>
        <label className="filter-date">From <DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="filter-date">To <DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <button className="primary" disabled={busy} onClick={() => void load()}>{busy ? "Loading…" : "Show"}</button>
        {([["exceptions", `Exceptions (${exceptions.length})`], ["people", "By person"], ["events", `All events (${ev.length})`]] as Array<[Tab, string]>).map(([k, l]) => <button key={k} type="button" className={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {cut && <p className="muted" style={{ marginTop: 8 }}>This period has more events than can be shown. Choose a shorter period to see them all.</p>}
    </section>
    {tab === "exceptions" && <section className="panel">
      {!exceptions.length ? <p>No exceptions in this period.</p> : exceptions.map((x: Exception) => <div key={x.rule + x.title} style={{ borderBottom: "1px solid #e4e9ee", padding: "10px 0" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}><b style={{ color: COLOR[x.severity] }}>{x.severity === "high" ? "Look first" : x.severity === "medium" ? "Worth a look" : "For your records"}</b><span>{x.title}</span>
          <button type="button" className="secondary" style={{ marginLeft: "auto" }} onClick={() => setOpen(open === x.rule + x.title ? "" : x.rule + x.title)}>{open === x.rule + x.title ? "Hide" : "Show events"}</button></div>
        <div className="muted" style={{ fontSize: 12 }}>{x.why}</div>
        {open === x.rule + x.title && table(x.events)}</div>)}
    </section>}
    {tab === "people" && <section className="panel"><div className="table-wrap"><table><thead><tr><th>User</th><th className="right">Events</th><th className="right">Refunds</th><th className="right">Reversed sales</th><th className="right">Discounts</th><th className="right">Drawer</th><th className="right">Failed</th><th className="right">Sensitive</th></tr></thead><tbody>
      {people.map(p => <tr key={String(p.userId)}><td>{p.user}</td><td className="right">{p.events}</td><td className="right">{p.refunds ? `${p.refunds} · ${money(p.refundTotal)}` : "—"}</td><td className="right">{p.voids ? `${p.voids} · ${money(p.voidTotal)}` : "—"}</td><td className="right">{p.discounts ? `${p.discounts} · ${money(p.discountTotal)}` : "—"}</td><td className="right">{p.drawers || "—"}</td><td className="right">{p.failed || "—"}</td><td className="right">{p.sensitive || "—"}</td></tr>)}
      {!people.length && <tr><td colSpan={8} className="muted">No events in this period.</td></tr>}</tbody></table></div>
      <p className="muted" style={{ fontSize: 12 }}>“Sensitive” counts journal reversals, period and year-end changes, undone reconciliations and deletions. Some accounting events do not record who did them and show under “—”.</p></section>}
    {tab === "events" && <section className="panel">
      <div className="table-actions wrap" style={{ marginBottom: 8, alignItems: "flex-end" }}>
        <label>User<select value={user} onChange={e => setUser(Number(e.target.value))}><option value={0}>Everyone</option>{users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>Area<select value={area} onChange={e => setArea(e.target.value)}><option value="">All</option>{areas.map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Event<select value={kind} onChange={e => setKind(e.target.value)}><option value="">All</option>{kinds.map(k => <option key={k} value={k}>{labelOf(k)} ({areaOf(k)})</option>)}</select></label>
        <label>Amount at least<input inputMode="numeric" style={{ width: 110 }} value={min} onChange={e => setMin(e.target.value)} /></label>
        <label>Search<input value={text} onChange={e => setText(e.target.value)} placeholder="name, receipt, reason…" /></label>
        <button type="button" className="secondary" onClick={() => csv(shown)}>Download CSV ({shown.length})</button></div>
      {table(shown)}{shown.length > 500 && <p className="muted">Showing the newest 500 of {shown.length}. Download the CSV for all of them.</p>}</section>}
  </>;
}
