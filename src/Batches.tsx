import { useEffect, useState } from "react";
import { addBatch, getExpiryReport, getWarnDays, initialiseBatches, setWarnDays, voidBatch, writeOffExpired } from "./batchDb";
import { checkBatch } from "./batchRules";
import type { ExpiryRow } from "./batchRules";
import { fmtQty, toMilli } from "./itemsCalc";
import { listItems } from "./itemsDb";
import type { Item } from "./itemsDb";
import { Modal, msg } from "./ui";
import DateField from "./DateField";
import { localDate } from "./parties";
import type { AppUser } from "./permissions";

type P = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => void; user: AppUser; canEdit: boolean };
type Report = Awaited<ReturnType<typeof getExpiryReport>>;
const LABEL = { expired: "Expired", soon: "Expiring soon", ok: "OK", none: "No expiry" } as const;

export default function Batches({ money, onNotice, onChanged, user, canEdit }: P) {
  const [rep, setRep] = useState<Report | null>(null), [items, setItems] = useState<Item[]>([]), [add, setAdd] = useState(false), [off, setOff] = useState<ExpiryRow | null>(null), [busy, setBusy] = useState(false);
  const [f, setF] = useState({ itemId: 0, batchNo: "", expiry: "", qty: "", on: localDate(), note: "" }), [warn, setWarn] = useState("30"), [show, setShow] = useState<"all" | "expired" | "soon">("all");
  async function load() { await initialiseBatches(); setRep(await getExpiryReport(localDate())); setItems((await listItems(false)).filter(i => i.kind === "stock")); setWarn(String(await getWarnDays())); }
  useEffect(() => { load().catch(e => onNotice(msg(e))); }, []);
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { onNotice(msg(e)); } setBusy(false); };
  if (!rep) return <section className="panel"><p>Loading…</p></section>;
  const rows = rep.rows.filter(r => show === "all" || r.status === show);
  return <>
    <section className="panel">
      <div className="panel-head"><div><h3>Batches and expiry</h3><p>Record batch or lot numbers and expiry dates. Quantities still come from your stock records; Msingi assumes the earliest-expiry stock is sold first, so each batch shows what is probably left.</p></div>{canEdit && <button className="primary" onClick={() => setAdd(true)}>Record a batch</button>}</div>
      <ul style={{ margin: "0 0 10px", paddingLeft: 18, fontSize: 13 }}>
        <li><b className={rep.expiredValue > 0 ? "red-text" : ""}>{money(rep.expiredValue)}</b> of stock has expired</li>
        <li><b>{money(rep.soonValue)}</b> expires within {rep.warnDays} days</li>
        {rep.unbatched.length > 0 && <li>{rep.unbatched.length} batched item{rep.unbatched.length === 1 ? " has" : "s have"} stock not covered by any recorded batch: {rep.unbatched.slice(0, 4).map(u => `${u.name} (${fmtQty(u.qtyMilli)} ${u.unit})`).join(", ")}</li>}</ul>
      <div className="table-actions wrap" style={{ marginBottom: 8 }}>
        {(["all", "expired", "soon"] as const).map(k => <button key={k} type="button" className={show === k ? "primary" : "secondary"} onClick={() => setShow(k)}>{k === "all" ? "All batches" : k === "expired" ? "Expired" : "Expiring soon"}</button>)}
        {canEdit && <label className="filter-date">Warn before expiry (days) <input inputMode="numeric" style={{ width: 70 }} value={warn} onChange={e => setWarn(e.target.value)} onBlur={() => run(async () => { await setWarnDays(Number(warn)); await load(); })} /></label>}
      </div>
      <div className="table-wrap"><table><thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th className="right">Days left</th><th className="right">Left (estimated)</th><th className="right">Value</th><th>Status</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id}><td>{r.name}</td><td>{r.batchNo}</td><td>{r.expiry ?? "—"}</td><td className="right">{r.daysLeft ?? "—"}</td><td className="right">{fmtQty(r.leftMilli)} {r.unit}</td><td className="right">{money(r.value)}</td>
          <td style={r.status === "soon" ? { color: "#b7791f" } : undefined} className={r.status === "expired" ? "red-text" : ""}>{LABEL[r.status]}</td>
          <td>{canEdit && r.status === "expired" && <button className="secondary" onClick={() => setOff(r)}>Write off</button>}{canEdit && <button className="secondary" style={{ marginLeft: 6 }} onClick={() => run(async () => { await voidBatch(r.id, user.id); await load(); })}>Remove record</button>}</td></tr>)}
        {!rows.length && <tr><td colSpan={8} className="muted">{rep.rows.length ? "Nothing in this view." : "No batches recorded yet."}</td></tr>}</tbody></table></div>
    </section>
    {add && <Modal eyebrow="Batches" title="Record a batch" onClose={() => setAdd(false)}>
      <form className="form-stack" onSubmit={e => { e.preventDefault(); run(async () => {
        let q = 0; try { q = toMilli(f.qty); } catch { throw new Error("Enter the quantity in this batch."); }
        const p = checkBatch({ batchNo: f.batchNo, expiry: f.expiry || null, receivedMilli: q, receivedOn: f.on }); if (!f.itemId) p.unshift("Choose the item."); if (p.length) throw new Error(p.join(" "));
        await addBatch({ itemId: f.itemId, batchNo: f.batchNo, expiry: f.expiry || null, receivedMilli: q, receivedOn: f.on, note: f.note }, user.id); setAdd(false); setF({ ...f, batchNo: "", qty: "", expiry: "", note: "" }); onNotice("Batch recorded."); onChanged(); await load(); }); }}>
        <label>Item<select value={f.itemId} onChange={e => setF({ ...f, itemId: Number(e.target.value) })}><option value={0}>Choose…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
        <label>Batch or lot number<input value={f.batchNo} onChange={e => setF({ ...f, batchNo: e.target.value })} /></label>
        <label>Quantity in this batch<input inputMode="decimal" value={f.qty} onChange={e => setF({ ...f, qty: e.target.value })} /></label>
        <label>Expiry date (leave empty if none)<DateField type="date" value={f.expiry} onChange={e => setF({ ...f, expiry: e.target.value })} /></label>
        <label>Date received<DateField type="date" value={f.on} onChange={e => setF({ ...f, on: e.target.value })} /></label>
        <label>Note (optional)<input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
        <p className="muted" style={{ fontSize: 12 }}>This only labels stock you have received. It does not add stock. Use Receive stock first, then record its batch here.</p>
        <button className="primary" disabled={busy}>Save batch</button></form></Modal>}
    {off && <Modal eyebrow="Batches" title={`Write off batch ${off.batchNo}?`} onClose={() => setOff(null)}>
      <p style={{ fontSize: 13 }}>This removes about {fmtQty(off.leftMilli)} {off.unit} of {off.name} (worth about {money(off.value)}) from stock as a “Damaged or expired” adjustment. The loss is posted to the books.</p>
      <div className="table-actions"><button className="primary" disabled={busy} onClick={() => run(async () => { const r = await writeOffExpired(off, localDate()); setOff(null); onNotice(`Written off (${r.reference}).`); onChanged(); await load(); })}>Write off</button><button className="secondary" onClick={() => setOff(null)}>Not now</button></div></Modal>}
  </>;
}
