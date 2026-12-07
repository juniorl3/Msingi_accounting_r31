import { useEffect, useState } from "react";
import DateField from "./DateField";
import { Modal, msg } from "./ui";
import { addDays, localDate } from "./parties";
import { cancelRequisition, convertRequisitions, createRequisition, listRequisitions, rejectRequisition } from "./purchasingDb";
import { getParties } from "./parties";
import { listItems } from "./itemsDb";
import { fmtQty, toMilli } from "./itemsCalc";
import { hasPerm, isViewOnly } from "./permissions";
import type { AppUser } from "./permissions";

type P = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => void; user: AppUser; version: number };
type Reqs = Awaited<ReturnType<typeof listRequisitions>>;
const TONE: Record<string, string> = { open: "#5277c6", converted: "#15936e", rejected: "#cf695c", cancelled: "#9aa5b2" };
const LABEL: Record<string, string> = { open: "Waiting for review", converted: "Turned into an order", rejected: "Declined", cancelled: "Cancelled" };

export default function Requisitions({ onNotice, onChanged, user, version }: P) {
  const edit = !isViewOnly(user), manage = edit && hasPerm(user, "purchasing"), raise = edit && hasPerm(user, "requisition");
  const [list, setList] = useState<Reqs>([]), [tick, setTick] = useState(0), [items, setItems] = useState<Array<{ id: number; name: string; unit: string; qty_milli: number }>>([]), [suppliers, setSuppliers] = useState<Array<{ id: number; name: string }>>([]);
  const [f, setF] = useState({ item: "", qty: "", reason: "", date: addDays(localDate(), 7) }), [picked, setPicked] = useState<number[]>([]), [conv, setConv] = useState(false), [rej, setRej] = useState<number | null>(null), [why, setWhy] = useState("");
  const [c, setC] = useState({ supplier: "", expected: addDays(localDate(), 7), terms: "", costs: {} as Record<number, string> });
  useEffect(() => { listRequisitions(user.id).then(setList).catch(e => onNotice(msg(e))); }, [version, tick, user.id]);
  useEffect(() => { listItems(false).then(a => setItems(a.filter(i => i.kind === "stock" && i.is_active).map(i => ({ id: i.id, name: i.name, unit: i.unit, qty_milli: i.qty_milli })))).catch(() => {}); if (manage) getParties("supplier").then(a => setSuppliers(a.filter(s => s.is_active).map(s => ({ id: s.id, name: s.name })))).catch(() => {}); }, [manage]);
  const run = async (fn: () => Promise<void>) => { try { await fn(); setTick(t => t + 1); onChanged(); } catch (e) { onNotice(msg(e)); } };
  const open = list.filter(r => r.status === "open"), sel = open.filter(r => picked.includes(r.id)), selItems: Array<[number, string]> = Array.from(new Map<number, string>(sel.map(r => [r.itemId, r.item] as [number, string])).entries());
  return <>
    {raise && <section className="panel"><h3>Ask for something to be bought</h3><p className="muted" style={{ fontSize: 12 }}>Say what is needed and why. This does not order anything: the store manager reviews it and prepares the purchase order.</p>
      <form className="table-actions wrap" style={{ alignItems: "flex-end" }} onSubmit={e => { e.preventDefault(); void run(async () => { const r = await createRequisition({ itemId: Number(f.item), qtyMilli: toMilli(f.qty), reason: f.reason, requiredDate: f.date, userId: user.id }); onNotice(`Request ${r.number} sent for review.`); setF({ ...f, item: "", qty: "", reason: "" }); }); }}>
        <label>Item<select value={f.item} onChange={e => setF({ ...f, item: e.target.value })} required><option value="">Choose item</option>{items.map(i => <option key={i.id} value={i.id}>{i.name} ({fmtQty(i.qty_milli)} {i.unit} in stock)</option>)}</select></label>
        <label>Quantity<input inputMode="decimal" style={{ width: 90 }} value={f.qty} onChange={e => setF({ ...f, qty: e.target.value })} required /></label>
        <label>Why is it needed?<input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} required /></label>
        <label>Needed by<DateField type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
        <button className="primary">Send request</button></form></section>}
    <section className="panel"><div className="panel-head"><div><h3>{manage ? "Purchase requests" : "My purchase requests"}</h3><p>{manage ? "Choose open requests and turn them into one purchase order draft. Several requests for the same item are combined." : "What you have asked for, and what happened to it."}</p></div>
      {manage && <button className="primary" disabled={!sel.length} onClick={() => { setC({ ...c, costs: {} }); setConv(true); }}>Create purchase order ({sel.length})</button>}</div>
      <div className="table-wrap"><table><thead><tr>{manage && <th></th>}<th>REQUEST</th><th>ITEM</th><th className="right">QUANTITY</th><th className="right">IN STOCK</th><th>REASON</th><th>NEEDED BY</th><th>REQUESTED BY</th><th>STATUS</th><th></th></tr></thead><tbody>
        {list.map(r => <tr key={r.id}>{manage && <td>{r.status === "open" && <input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={picked.includes(r.id)} onChange={e => setPicked(e.target.checked ? [...picked, r.id] : picked.filter(x => x !== r.id))} />}</td>}
          <td>{r.number}<small style={{ display: "block", color: "#9aa5b2" }}>{r.createdAt.slice(0, 10)}</small></td><td>{r.item}</td><td className="right">{fmtQty(r.qtyMilli)} {r.unit}</td><td className="right">{fmtQty(r.onHand)}</td><td>{r.reason}</td><td>{r.requiredDate}</td><td>{r.requester || "—"}</td>
          <td style={{ color: TONE[r.status], fontWeight: 600 }}>{LABEL[r.status]}{r.poNumber ? ` · ${r.poNumber}` : ""}{r.reviewNote ? <small style={{ display: "block", fontWeight: 400 }}>{r.reviewNote}</small> : null}</td>
          <td className="right">{r.status === "open" && edit && (r.requesterId === user.id || manage) && <button className="text-button" onClick={() => run(() => cancelRequisition(r.id, user.id))}>Cancel</button>}{r.status === "open" && manage && <> · <button className="text-button" onClick={() => { setRej(r.id); setWhy(""); }}>Decline</button></>}</td></tr>)}
        {!list.length && <tr><td colSpan={10} className="muted">No requests yet.</td></tr>}</tbody></table></div></section>
    {rej !== null && <Modal eyebrow="PURCHASE REQUEST" title="Decline this request" onClose={() => setRej(null)}><form onSubmit={e => { e.preventDefault(); void run(async () => { await rejectRequisition(rej, why, user.id); setRej(null); }); }}><label>Reason for the requester<input value={why} onChange={e => setWhy(e.target.value)} required autoFocus /></label><button className="primary submit" disabled={!why.trim()}>Decline</button></form></Modal>}
    {conv && <Modal eyebrow="PURCHASE ORDER" title="Create a purchase order from requests" onClose={() => setConv(false)}>
      <form onSubmit={e => { e.preventDefault(); void run(async () => { const costs: Record<number, number> = {}; for (const [id] of selItems) costs[id] = Number(c.costs[id]); const r = await convertRequisitions({ ids: sel.map(x => x.id), supplierId: Number(c.supplier), unitCosts: costs, orderDate: localDate(), expectedDate: c.expected, paymentTerms: c.terms, userId: user.id }); onNotice(r.stage === "draft" ? `${r.number} saved as a draft. Submit it for approval under Purchasing.` : `${r.number} created and approved.`); setConv(false); setPicked([]); }); }}>
        <label>Supplier<select value={c.supplier} onChange={e => setC({ ...c, supplier: e.target.value })} required><option value="">Choose supplier</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}><label>Expected delivery<DateField type="date" value={c.expected} onChange={e => setC({ ...c, expected: e.target.value })} /></label><label>Payment terms<input value={c.terms} onChange={e => setC({ ...c, terms: e.target.value })} placeholder="e.g. 30 days" /></label></div>
        {selItems.map(([id, name]) => <label key={id}>Expected cost of {name} each, before VAT<input inputMode="decimal" value={c.costs[id] ?? ""} onChange={e => setC({ ...c, costs: { ...c.costs, [id]: e.target.value } })} required /></label>)}
        <button className="primary submit">Create purchase order</button></form></Modal>}
  </>;
}
