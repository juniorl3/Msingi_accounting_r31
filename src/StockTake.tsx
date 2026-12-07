import { useEffect, useMemo, useState } from "react";
import { cancelCount, finaliseCount, getCount, initialiseStocktake, listCounts, saveCounts, startCount } from "./stocktakeDb";
import type { CountDetail } from "./stocktakeDb";
import { adjustmentPlan, parseCounted, suspicious, varianceMilli, varianceValue } from "./countRules";
import { fmtQty } from "./itemsCalc";
import { listItemCategories } from "./itemsDb";
import { Modal, msg } from "./ui";
import DateField from "./DateField";
import { localDate } from "./parties";
import { useSplit } from "./useSplit";
import type { AppUser } from "./permissions";

type P = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => void; user: AppUser };
type Row = Awaited<ReturnType<typeof listCounts>>[number];

export default function StockTake({ money, onNotice, onChanged, user }: P) {
  const [counts, setCounts] = useState<Row[]>([]), [openId, setOpenId] = useState<number | null>(null), [d, setD] = useState<CountDetail | null>(null);
  const [typed, setTyped] = useState<Record<number, string>>({}), [reveal, setReveal] = useState(false), [startOpen, setStartOpen] = useState(false), [confirm, setConfirm] = useState(false), [onlyDiff, setOnlyDiff] = useState(false), [busy, setBusy] = useState(false);
  const [date, setDate] = useState(localDate()), [note, setNote] = useState(""), [cat, setCat] = useState(""), [blind, setBlind] = useState(false), [cats, setCats] = useState<string[]>([]), SP = useSplit(), [where, setWhere] = useState<string>("");
  async function load() { await initialiseStocktake(); setCounts(await listCounts()); setCats((await listItemCategories()).map(c => c.name)); if (openId !== null) { const x = await getCount(openId); setD(x); setTyped(Object.fromEntries(x.lines.map(l => [l.lineId, l.countedMilli === null ? "" : String(l.countedMilli / 1000)]))); } }
  useEffect(() => { load().catch(e => onNotice(msg(e))); }, [openId]);
  const wrap = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch (e) { onNotice(msg(e)); } setBusy(false); };
  const lines = useMemo(() => (d?.lines ?? []).map(l => { const t = typed[l.lineId] ?? "", p = parseCounted(t); return { ...l, countedMilli: p === "bad" ? l.countedMilli : p, bad: p === "bad" }; }), [d, typed]);
  const open = d?.head.status === "open", hide = !!d && open && d.head.blind === 1 && !reveal;
  const plan = adjustmentPlan(lines), shown = lines.filter(l => !onlyDiff || (varianceMilli(l) ?? 0) !== 0);
  const counted = lines.filter(l => l.countedMilli !== null).length, net = lines.reduce((s, l) => s + (varianceValue(l) ?? 0), 0);
  const save = () => wrap(async () => { if (lines.some(l => l.bad)) throw new Error("Fix the highlighted quantities first: use numbers like 12 or 12.5."); await saveCounts(d!.head.id, lines.map(l => ({ lineId: l.lineId, countedMilli: l.countedMilli }))); onNotice("Counts saved."); await load(); });
  if (!d) return <>
    <section className="panel"><div className="panel-head"><div><h3>Stock-taking</h3><p>Count what is on the shelves, compare with the books, then post the differences. Counting changes nothing until you finish the count.</p></div><button className="primary" onClick={() => setStartOpen(true)}>Start a count</button></div>
      <div className="table-wrap"><table><thead><tr><th>#</th><th>Date</th><th>Scope</th><th>Status</th><th className="right">Counted</th><th>Note</th><th></th></tr></thead><tbody>
        {counts.map(c => <tr key={c.id}><td>{c.id}</td><td>{c.counted_on}</td><td>{c.location_name ? `${c.location_name} · ` : ""}{c.category || "All stock"}{c.blind ? " (blind)" : ""}</td><td>{c.status === "open" ? "Open" : c.status === "finalised" ? "Finished" : "Cancelled"}</td><td className="right">{c.counted} of {c.items}</td><td>{c.note}</td><td><button className="secondary" onClick={() => { setReveal(false); setOpenId(c.id); }}>{c.status === "open" ? "Continue" : "View report"}</button></td></tr>)}
        {!counts.length && <tr><td colSpan={7} className="muted">No counts yet.</td></tr>}</tbody></table></div></section>
    {startOpen && <Modal eyebrow="Stock-taking" title="Start a count" onClose={() => setStartOpen(false)}>
      <form className="form-stack" onSubmit={e => { e.preventDefault(); wrap(async () => { const id = await startCount({ date, note, category: cat, blind, locationId: SP.multi ? (where === "all" ? null : Number(where || SP.locs.find(l => l.isMain)?.id)) : null }, user.id); setStartOpen(false); setReveal(false); setOpenId(id); }); }}>
        <label>Count date<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        {SP.multi && <label>Where are you counting?<select value={where || String(SP.locs.find(l => l.isMain)?.id ?? "")} onChange={e => setWhere(e.target.value)}>{SP.locs.map(l => <option key={l.id} value={l.id}>{l.name}{l.isMain ? " (main store)" : ""}</option>)}<option value="all">Everything together (all places)</option></select><small>Count one place at a time. A difference is applied at the place you count.</small></label>}
        <label>What to count<select value={cat} onChange={e => setCat(e.target.value)}><option value="">All stock items</option>{cats.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
        <label>Note (optional)<input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Month-end count, main shop" /></label>
        <label className="check-label"><input type="checkbox" checked={blind} onChange={e => setBlind(e.target.checked)} /><span><b>Blind count</b> Hide the system quantities from the person counting, so nobody is tempted to copy them.</span></label>
        <button className="primary" disabled={busy}>Start counting</button></form></Modal>}
  </>;
  return <section className="panel">
    <div className="panel-head"><div><h3>Count #{d.head.id}: {d.head.location_name ? `${d.head.location_name} · ` : ""}{d.head.category || "All stock"}</h3><p>{d.head.counted_on}{d.head.note ? ` · ${d.head.note}` : ""} · {open ? "Open" : d.head.status === "finalised" ? "Finished" : "Cancelled"} · {counted} of {lines.length} counted</p></div><button className="secondary" onClick={() => { setOpenId(null); setD(null); }}>Back to all counts</button></div>
    {!hide && <ul style={{ margin: "0 0 10px", paddingLeft: 18, fontSize: 13 }}>
      <li>{d.summary.matched} matched, {d.summary.over} over, {d.summary.short} short{d.summary.accuracyPct !== null ? ` (${d.summary.accuracyPct}% accurate)` : ""}</li>
      <li>{open ? "Estimated" : "Posted"} net difference: <b className={(open ? net : d.postedGain - d.postedLoss) < 0 ? "red-text" : "green-text"}>{money(open ? net : d.postedGain - d.postedLoss)}</b>{!open && <> (gains {money(d.postedGain)}, losses {money(d.postedLoss)})</>}</li></ul>}
    <div className="table-actions wrap" style={{ marginBottom: 8 }}>
      {open && <button className="primary" disabled={busy} onClick={save}>Save counts</button>}
      {open && d.head.blind === 1 && <button className="secondary" onClick={() => setReveal(!reveal)}>{reveal ? "Hide system quantities" : "Reveal variances"}</button>}
      {!hide && <label className="check-label" style={{ margin: 0 }}><input type="checkbox" checked={onlyDiff} onChange={e => setOnlyDiff(e.target.checked)} /><span>Only differences</span></label>}
      {open && <button className="secondary" disabled={busy || counted === 0} onClick={() => setConfirm(true)}>Finish and post differences</button>}
      {open && <button className="secondary" disabled={busy} onClick={() => wrap(async () => { await cancelCount(d.head.id, user.id); onNotice("Count cancelled. Nothing was posted."); setOpenId(null); setD(null); await load(); })}>Cancel count</button>}
    </div>
    <div className="table-wrap"><table><thead><tr><th>Item</th><th>Category</th>{!hide && <th className="right">{open ? "Books now" : "Books then"}</th>}<th className="right">Counted ({open ? "enter" : "final"})</th>{!hide && <><th className="right">Difference</th><th className="right">Value</th></>}</tr></thead><tbody>
      {shown.map(l => { const v = varianceMilli(l), val = varianceValue(l); return <tr key={l.lineId} style={suspicious(l) ? { background: "#fff6e5" } : undefined}>
        <td>{l.name}</td><td>{l.category}</td>{!hide && <td className="right">{fmtQty(l.systemMilli)} {l.unit}</td>}
        <td className="right">{open ? <input inputMode="decimal" value={typed[l.lineId] ?? ""} onChange={e => setTyped({ ...typed, [l.lineId]: e.target.value })} style={{ width: 90, textAlign: "right", borderColor: l.bad ? "#d66c5e" : undefined }} aria-label={`Counted ${l.name}`} /> : l.countedMilli === null ? "Not counted" : `${fmtQty(l.countedMilli)} ${l.unit}`}</td>
        {!hide && <><td className={"right " + (v === null || v === 0 ? "" : v < 0 ? "red-text" : "green-text")}>{v === null ? "—" : v === 0 ? "✓" : `${v > 0 ? "+" : ""}${fmtQty(v)} ${l.unit}`}{suspicious(l) ? " ⚠" : ""}</td><td className="right">{val === null || val === 0 ? "—" : money(val)}</td></>}</tr>; })}
    </tbody></table></div>
    {!hide && lines.some(l => suspicious(l)) && <p className="muted" style={{ fontSize: 12 }}>⚠ marks very large differences. Recount those items before finishing; a typing slip would post a wrong adjustment.</p>}
    {confirm && <Modal eyebrow="Stock-taking" title="Finish this count?" onClose={() => setConfirm(false)}>
      <p style={{ fontSize: 13 }}>This posts {plan.post.length} stock adjustment{plan.post.length === 1 ? "" : "s"} (reason: Stock-take difference) with an estimated net value of <b>{money(net)}</b>. {lines.length - counted} item{lines.length - counted === 1 ? " was" : "s were"} not counted and will be left as they are.</p>
      {plan.skipped.length > 0 && <p className="red-text" style={{ fontSize: 12 }}>{plan.skipped.length} item(s) cannot be adjusted because no cost is known: {plan.skipped.map(s => s.line.name).join(", ")}.</p>}
      <div className="table-actions"><button className="primary" disabled={busy} onClick={() => wrap(async () => { await save(); const r = await finaliseCount(d.head.id, localDate(), user.id); setConfirm(false); onNotice(`Count finished: ${r.posted} adjustment${r.posted === 1 ? "" : "s"} posted${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}.`); onChanged(); await load(); })}>Post differences</button><button className="secondary" onClick={() => setConfirm(false)}>Not yet</button></div></Modal>}
  </section>;
}
