import { useEffect, useState } from "react";
import { addLocation, closeLocation, getLocationReport, initialiseLocations, listTransfers, renameLocation, transferStock, voidTransfer } from "./locationDb";
import { checkTransfer } from "./locationRules";
import type { ItemSplit } from "./locationRules";
import { fmtQty, toMilli } from "./itemsCalc";
import { Modal, msg } from "./ui";
import DateField from "./DateField";
import { localDate } from "./parties";
import type { AppUser } from "./permissions";
import StockFilterBar, { NO_FILTER } from "./StockFilterBar";
import type { StockFilterState } from "./StockFilterBar";
import { categoriesOf, filterStock } from "./stockFilter";

type P = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => void; user: AppUser; canEdit: boolean };
type Report = Awaited<ReturnType<typeof getLocationReport>>;
type Transfers = Awaited<ReturnType<typeof listTransfers>>;

export default function Locations({ money, onNotice, onChanged, user, canEdit }: P) {
  const [rep, setRep] = useState<Report | null>(null), [trs, setTrs] = useState<Transfers>([]), [busy, setBusy] = useState(false), [sf, setSf] = useState<StockFilterState>(NO_FILTER), [newName, setNewName] = useState("");
  const [tr, setTr] = useState(false), [f, setF] = useState({ from: 0, to: 0, date: localDate(), note: "" }), [lines, setLines] = useState<Array<{ itemId: number; qty: string }>>([{ itemId: 0, qty: "" }]);
  async function load() { await initialiseLocations(); setRep(await getLocationReport()); setTrs(await listTransfers(30)); }
  useEffect(() => { load().catch(e => onNotice(msg(e))); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { onNotice(msg(e)); } setBusy(false); };
  if (!rep) return <section className="panel"><p>Loading…</p></section>;
  const main = rep.locations.find(l => l.isMain), all = rep.split.filter(s => s.totalMilli > 0), rows = filterStock<ItemSplit & { qty_milli: number; reorder_milli: number }>(all.map(s => ({ ...s, qty_milli: s.totalMilli, reorder_milli: 0 })), { q: sf.q, category: sf.category });
  const here = (itemId: number, loc: number) => rep.split.find(s => s.itemId === itemId)?.byLocation[loc] ?? 0;
  const openTransfer = (itemId = 0) => { setF({ from: main?.id ?? 0, to: rep.locations.find(l => !l.isMain)?.id ?? 0, date: localDate(), note: "" }); setLines([{ itemId, qty: "" }]); setTr(true); };
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Stock locations</h3><p>See where your stock is held and move it between places. Moving stock changes where it is, never how much you own, so your stock value and books do not change.</p></div>
        {canEdit && rep.locations.length > 1 && <button className="primary" onClick={() => openTransfer()}>Transfer stock</button>}</div>
      {canEdit && rep.locations.length < 2 && <div className="note" style={{ marginTop: 0, marginBottom: 14 }}><b>To move stock you need a second location</b><span>Add one below under “Locations” (for example Shop or Warehouse). The Transfer stock button then appears here, and each item gets a Move button.</span></div>}
      {rep.short.length > 0 && <div className="notice warn" style={{ marginBottom: 10 }}>The main store looks short for {rep.short.slice(0, 4).map(s => s.name).join(", ")}{rep.short.length > 4 ? "…" : ""}. Sales took more than the main store was recorded to hold, so some stock recorded as held elsewhere has probably been sold from the main store. Transfer it back or check the other locations.</div>}
      <div className="table-actions wrap" style={{ marginBottom: 8 }}>
        {rep.locations.map(l => <span key={l.id} className="chip">{l.name}: <b>{money(rep.values[l.id] ?? 0)}</b></span>)}
        </div>
      <StockFilterBar value={sf} onChange={setSf} categories={categoriesOf(all)} shown={rows.length} total={all.length} noStatus placeholder="Find an item" />
      <div className="scroll-y"><table><thead><tr><th>Item</th>{rep.locations.map(l => <th key={l.id} className="right">{l.name}</th>)}<th className="right">Total</th>{canEdit && rep.locations.length > 1 && <th></th>}</tr></thead><tbody>
        {rows.map(s => <tr key={s.itemId}><td>{s.name}</td>{rep.locations.map(l => <td key={l.id} className={"right" + (s.byLocation[l.id] < 0 ? " red-text" : "")}>{fmtQty(s.byLocation[l.id] ?? 0)}</td>)}<td className="right"><b>{fmtQty(s.totalMilli)} {s.unit}</b></td>{canEdit && rep.locations.length > 1 && <td><button className="text-button" onClick={() => openTransfer(s.itemId)}>Move</button></td>}</tr>)}
        {!rows.length && <tr><td colSpan={rep.locations.length + 3} className="muted">No stock in this view.</td></tr>}</tbody></table></div>
    </section>
    <section className="panel">
      <h3>Locations</h3>
      <ul style={{ paddingLeft: 18, fontSize: 13 }}>{rep.locations.map(l => <li key={l.id} style={{ marginBottom: 4 }}>{l.name}{l.isMain && " (main store)"}
        {canEdit && <> <button className="secondary" style={{ marginLeft: 8 }} onClick={() => { const n = window.prompt("New name", l.name); if (n) run(async () => { await renameLocation(l.id, n); await load(); }); }}>Rename</button>
          {!l.isMain && <button className="secondary" style={{ marginLeft: 6 }} onClick={() => run(async () => { await closeLocation(l.id); onNotice(`${l.name} closed.`); await load(); })}>Close</button>}</>}</li>)}</ul>
      {canEdit && <form className="table-actions" onSubmit={e => { e.preventDefault(); run(async () => { await addLocation(newName); setNewName(""); await load(); }); }}><input placeholder="New location, e.g. Shop or Warehouse" value={newName} onChange={e => setNewName(e.target.value)} /><button className="secondary" disabled={busy}>Add location</button></form>}
    </section>
    <section className="panel">
      <h3>Recent transfers</h3>
      <div className="table-wrap"><table><thead><tr><th>Ref</th><th>Date</th><th>From → To</th><th>Items</th><th></th></tr></thead><tbody>
        {trs.map(t => <tr key={t.id} style={t.is_void ? { opacity: .55 } : undefined}><td>{t.ref}{t.is_void ? " (undone)" : ""}</td><td>{t.transfer_date}</td><td>{t.from_name} → {t.to_name}</td><td>{t.lines}</td>
          <td>{canEdit && !t.is_void && <button className="secondary" onClick={() => run(async () => { await voidTransfer(t.id, user.id); onNotice("Transfer undone."); onChanged(); await load(); })}>Undo</button>}</td></tr>)}
        {!trs.length && <tr><td colSpan={5} className="muted">No transfers yet.</td></tr>}</tbody></table></div>
    </section>
    {tr && <Modal eyebrow="Stock locations" title="Transfer stock" onClose={() => setTr(false)}>
      <form className="form-stack" onSubmit={e => { e.preventDefault(); run(async () => {
        const ls = lines.filter(l => l.itemId || l.qty).map(l => { let m = 0; try { m = toMilli(l.qty); } catch { /* checked below */ } return { itemId: l.itemId, qtyMilli: m }; });
        const names: Record<number, string> = {}, avail: Record<number, number> = {}; for (const s of rep.split) { names[s.itemId] = s.name; avail[s.itemId] = here(s.itemId, f.from); }
        const p = checkTransfer(f.from, f.to, ls, avail, names); if (p.length) throw new Error(p.join(" "));
        const r = await transferStock({ date: f.date, fromId: f.from, toId: f.to, lines: ls, note: f.note }, user.id); setTr(false); onNotice(`Transferred (${r.ref}).`); onChanged(); await load(); }); }}>
        <label>From<select value={f.from} onChange={e => setF({ ...f, from: Number(e.target.value) })}>{rep.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>To<select value={f.to} onChange={e => setF({ ...f, to: Number(e.target.value) })}>{rep.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>Date<DateField type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
        {lines.map((l, i) => <div key={i} className="table-actions"><select value={l.itemId} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, itemId: Number(e.target.value) } : x))}><option value={0}>Item…</option>{rep.split.filter(s => here(s.itemId, f.from) > 0).map(s => <option key={s.itemId} value={s.itemId}>{s.name} ({fmtQty(here(s.itemId, f.from))} here)</option>)}</select>
          <input inputMode="decimal" placeholder="Qty" style={{ width: 90 }} value={l.qty} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} /></div>)}
        <button type="button" className="secondary" onClick={() => setLines([...lines, { itemId: 0, qty: "" }])}>Add another item</button>
        <label>Note (optional)<input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
        <button className="primary" disabled={busy}>Transfer</button></form></Modal>}
  </>;
}
