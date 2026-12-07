import { showPrintPreview } from "./printPreview";
import { listLocations } from "./locationDb";
import type { Loc } from "./locationRules";
import { Fragment, useEffect, useState } from "react";
import { Plus, Trash2, Download } from "lucide-react";
import { amendPurchaseOrder, approvePurchaseOrder, cancelPurchaseOrder, getGrniMode, getPoTrail, getVariancePct, listUnverified, returnPurchaseOrder, setGrniMode, setVariancePct, updateDraftPurchaseOrder, verifyInvoice, createPurchaseOrder, createSupplierReturn, getApprovalLimit, getOnOrder, getPoMatching, getSupplierStatement, listDiscrepancies, listPurchaseOrders, listReceipts, listReturnableBills, listSupplierReturns, markPoSent, receiveGoods, rejectPurchaseOrder, setApprovalLimit, submitPurchaseOrder } from "./purchasingDb";
import type { GrnView, PoView, ReturnableBill, ReturnView } from "./purchasingDb";
import { PO_LABEL, orderLineValue, statementCsv } from "./purchasingLogic";
import type { SupplierStatement } from "./purchasingLogic";
import { getParties, localDate, addDays } from "./parties";
import type { Party } from "./parties";
import { listItems } from "./itemsDb";
import type { Item } from "./itemsDb";
import { fmtQty, toMilli } from "./itemsCalc";
import type { ItemVat } from "./itemsCalc";
import type { VatPrefs } from "./business";
import DateField from "./DateField";
import { Confirm, Modal, downloadCsv, msg } from "./ui";
import { hasPerm, isViewOnly } from "./permissions";
import type { AppUser, Perm } from "./permissions";
import { canReceive } from "./poControl";

type Props = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => Promise<void>; version: number; vatPrefs: VatPrefs; user: AppUser };
type Tab = "orders" | "invoices" | "onorder" | "receipts" | "returns" | "statements";
const can = (u: AppUser, perm: Perm) => hasPerm(u, perm) && !isViewOnly(u);
const num = (s: string) => Number(s.replace(/,/g, "")) || 0;

export default function Purchasing(p: Props) {
  const [tab, setTab] = useState<Tab>("orders");
  const tabs: Array<[Tab, string]> = [["orders", "Purchase orders"], ["invoices", "Invoices to match"], ["onorder", "On order & matching"], ["receipts", "Goods received"], ["returns", "Supplier returns"], ["statements", "Supplier statements"]];
  return <>
    <div className="table-actions wrap" style={{ marginBottom: 14 }}>{tabs.map(([k, l]) => <button key={k} type="button" className={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === "orders" && <Orders {...p} />}
    {tab === "invoices" && <Invoices {...p} />}
    {tab === "onorder" && <OnOrder {...p} />}
    {tab === "receipts" && <Receipts {...p} />}
    {tab === "returns" && <Returns {...p} />}
    {tab === "statements" && <Statements {...p} />}
  </>;
}

// ---------- purchase orders ----------
function Orders(p: Props) {
  const [pos, setPos] = useState<PoView[]>([]), [open, setOpen] = useState<number | null>(null), [form, setForm] = useState(false), [recv, setRecv] = useState<PoView | "none" | null>(null), [cancel, setCancel] = useState<PoView | null>(null), [reason, setReason] = useState(""), [tick, setTick] = useState(0), [rejectPo, setRejectPo] = useState<PoView | null>(null), [limit, setLimit] = useState<string>(""), [limitOn, setLimitOn] = useState(false), [editPo, setEditPo] = useState<{ po: PoView; mode: "draft" | "amend" } | null>(null), [returnPo, setReturnPo] = useState<PoView | null>(null), [trail, setTrail] = useState<{ po: PoView; rows: Awaited<ReturnType<typeof getPoTrail>> } | null>(null), [grni, setGrni] = useState(false), [vpct, setVpct] = useState("5");
  useEffect(() => { getGrniMode().then(setGrni).catch(() => {}); getVariancePct().then(v => setVpct(String(v))).catch(() => {}); }, [tick]);
  useEffect(() => { getApprovalLimit().then(l => { setLimitOn(l !== null); setLimit(l === null ? "" : String(l)); }).catch(() => {}); }, [tick]);
  useEffect(() => { listPurchaseOrders(localDate()).then(setPos).catch(e => p.onNotice(msg(e))); }, [p.version, tick]);
  const changed = async () => { await p.onChanged(); setTick(t => t + 1); };
  const tone: Record<string, string> = { draft: "#8995a3", pending: "#b17a28", approved: "#5277c6", sent: "#5277c6", partial: "#b17a28", received: "#15936e", cancelled: "#9aa5b2", rejected: "#cf695c" };
  const act = async (fn: () => Promise<void>, ok: string) => { try { await fn(); p.onNotice(ok); await changed(); } catch (e) { p.onNotice(msg(e)); } };
  return <section className="panel">
    <div className="panel-head"><div><h3>Purchase orders</h3><p>An order is a request to a supplier, not stock. Stock and the supplier bill are recorded only when goods are received and accepted.</p></div>
      <div className="table-actions">{can(p.user, "receiving") && can(p.user, "direct_receipt") && <button className="secondary" onClick={() => setRecv("none")}>Receive without an order</button>}{can(p.user, "purchasing") && <button className="primary" onClick={() => setForm(true)}><Plus size={15} /> New order</button>}</div></div>
    {can(p.user, "accounting") && <div style={{ display: "grid", gap: 10, marginBottom: 14, padding: "12px 14px", border: "1px solid #e6ecf1", borderRadius: 10, background: "#fafcfd", fontSize: 13 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input type="checkbox" id="po-limit-on" style={{ width: 18, height: 18, accentColor: "#188c79" }} checked={limitOn} onChange={async e => { try { await setApprovalLimit(e.target.checked ? Number(limit.replace(/\D/g, "")) || 0 : null, p.user.id); setTick(t => t + 1); } catch (er) { p.onNotice(msg(er)); } }} />
        <label htmlFor="po-limit-on" style={{ display: "inline", fontWeight: 600 }}>Orders above</label>
        <input inputMode="numeric" aria-label="Approval limit in TZS" style={{ width: 130, border:"1px solid #d9e0e8",borderRadius:8,height:34,padding:"0 10px",font:"inherit" }} value={limit} disabled={!limitOn} onChange={e => setLimit(e.target.value)} onBlur={async () => { if (limitOn) { try { await setApprovalLimit(Number(limit.replace(/\D/g, "")) || 0, p.user.id); } catch (er) { p.onNotice(msg(er)); } } }} />
        <span>TZS need approval by someone else before they can be sent or received. Off: orders are approved when created.</span></div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input type="checkbox" id="po-grni" style={{ width: 18, height: 18, accentColor: "#188c79" }} checked={grni} onChange={async e => { try { await setGrniMode(e.target.checked, p.user.id); setTick(t => t + 1); } catch (er) { p.onNotice(msg(er)); } }} />
        <label htmlFor="po-grni" style={{ display: "inline", fontWeight: 600 }}>Post the supplier bill when the invoice is verified</label>
        <span style={{ color: "#6b7a8c" }}>Goods received are held as “goods received not invoiced” until then.</span></div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontWeight: 600 }}>Invoice price difference needing approval above</span>
        <input inputMode="numeric" aria-label="Invoice price difference in percent" style={{ width: 64, border:"1px solid #d9e0e8",borderRadius:8,height:34,padding:"0 10px",font:"inherit" }} value={vpct} onChange={e => setVpct(e.target.value)} onBlur={async () => { try { await setVariancePct(Number(vpct), p.user.id); } catch (er) { p.onNotice(msg(er)); } }} /> <span>%</span></div>
    </div>}
    {pos.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No purchase orders yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>ORDER</th><th>SUPPLIER</th><th>ORDERED</th><th>EXPECTED</th><th className="right">EXPECTED VALUE</th><th>STATUS</th><th></th></tr></thead><tbody>
        {pos.map(o => <Fragment key={o.id}>
          <tr><td><button className="text-button journal-link" onClick={() => setOpen(open === o.id ? null : o.id)}>{o.number}</button></td><td className="description">{o.supplierName}{o.locationId ? <small style={{ display: "block", color: "#9aa5b2" }}>Deliver to {o.locationName}</small> : null}</td><td>{o.orderDate}</td>
            <td className={o.late ? "red-text" : ""}>{o.expectedDate}{o.late ? " (late)" : ""}</td><td className="right">{p.money(o.value)}</td><td style={{ color: tone[o.shown.key], fontWeight: 600 }}>{o.shown.label}</td>
            <td className="right">
              {o.stage === "draft" && o.status !== "cancelled" && can(p.user, "purchasing") && <><button className="text-button" onClick={() => setEditPo({ po: o, mode: "draft" })}>Edit</button> · <button className="text-button" onClick={() => act(() => submitPurchaseOrder(o.id, p.user.id), `${o.number} sent for approval.`)}>Submit</button> · </>}
              {o.stage === "pending" && o.status !== "cancelled" && can(p.user, "po_approve") && <><button className="text-button" onClick={() => act(() => approvePurchaseOrder(o.id, p.user.id), `${o.number} approved.`)}>Approve</button> · <button className="text-button" onClick={() => { setReturnPo(o); setReason(""); }}>Return</button> · <button className="text-button" onClick={() => { setRejectPo(o); setReason(""); }}>Reject</button> · </>}
              {o.stage === "approved" && o.status !== "cancelled" && <><button className="text-button" onClick={() => printPo(o, p.money)}>Print</button> · </>}
              {o.stage === "approved" && !o.sent && o.status === "open" && can(p.user, "po_send") && <><button className="text-button" onClick={() => act(() => markPoSent(o.id, p.user.id), `${o.number} marked as sent to the supplier.`)}>Mark sent</button> · </>}
              {canReceive(o.stage, o.status) && can(p.user, "receiving") && <><button className="text-button" onClick={() => setRecv(o)}>Receive</button> · </>}
              {o.stage === "approved" && (o.status === "open" || o.status === "partial") && can(p.user, "purchasing") && <><button className="text-button" onClick={() => setEditPo({ po: o, mode: "amend" })}>Amend</button> · </>}
              <button className="text-button" onClick={async () => { try { setTrail({ po: o, rows: await getPoTrail(o.id) }); } catch (e) { p.onNotice(msg(e)); } }}>History</button>{(o.status === "open" || o.status === "partial") && o.stage !== "rejected" && can(p.user, "purchasing") && <> · <button className="text-button" onClick={() => { setCancel(o); setReason(""); }}>Cancel</button></>}</td></tr>
          {open === o.id && <tr><td colSpan={7} style={{ background: "#fafbfc" }}>
            <p style={{ fontSize: 12, margin: "4px 0" }}>Order total <b>{p.money(o.value)}</b> · Accepted so far <b>{p.money(o.receivedValue)}</b> · Still to be delivered <b>{p.money(o.outstandingValue)}</b> · Invoice: <b>{o.invoiceStatus}</b>{o.revision > 0 ? ` · Revision ${o.revision}` : ""}{o.returnNote ? ` · Returned: ${o.returnNote}` : ""}</p>
        <p style={{ fontSize: 11, color: "#718094", margin: "4px 0 8px" }}>{[o.createdByName && `Created by ${o.createdByName}`, o.approvedByName && `approved by ${o.approvedByName}`, o.sentAt && `sent ${o.sentAt.slice(0, 10)}`, o.paymentTerms && `payment terms: ${o.paymentTerms}`, o.rejected > 0 && `${fmtQty(o.rejected)} rejected on delivery`, o.note && `note: ${o.note}`].filter(Boolean).join(" · ")}</p>
            <table><thead><tr><th>ITEM</th><th className="right">ORDERED</th><th className="right">RECEIVED</th><th className="right">STILL DUE</th><th className="right">EXPECTED COST EACH</th><th className="right">EXPECTED VALUE</th></tr></thead><tbody>
              {o.lines.map(l => <tr key={l.id}><td className="description">{l.name}</td><td className="right">{fmtQty(l.ordered)} {l.unit}</td><td className="right">{fmtQty(l.received)}</td><td className="right">{fmtQty(l.remaining)}</td><td className="right">{p.money(l.unitCost)}</td><td className="right">{p.money(l.value)}</td></tr>)}</tbody></table></td></tr>}
        </Fragment>)}
      </tbody></table></div>}
    {form && <PoForm {...p} onClose={() => setForm(false)} changed={changed} />}
    {recv && <ReceiveForm {...p} po={recv === "none" ? null : recv} onClose={() => setRecv(null)} changed={changed} />}
    {returnPo && <Modal eyebrow="PURCHASE ORDER" title={`Return ${returnPo.number}`} onClose={() => setReturnPo(null)}>
      <form onSubmit={async e => { e.preventDefault(); await act(() => returnPurchaseOrder(returnPo.id, reason, p.user.id), `${returnPo.number} returned to its preparer.`); setReturnPo(null); }}>
        <label>What needs to change?<input value={reason} onChange={e => setReason(e.target.value)} required autoFocus /></label><button className="primary submit" disabled={!reason.trim()}>Return for changes</button></form></Modal>}
    {trail && <Modal eyebrow="AUDIT TRAIL" title={trail.po.number} onClose={() => setTrail(null)} wide><div className="table-wrap"><table><thead><tr><th>WHEN</th><th>WHO</th><th>WHAT</th></tr></thead><tbody>{trail.rows.map((r, i) => <tr key={i}><td>{r.at}</td><td>{r.who || "—"}</td><td>{r.text}</td></tr>)}{!trail.rows.length && <tr><td colSpan={3} className="muted">Nothing recorded.</td></tr>}</tbody></table></div></Modal>}
    {editPo && <PoForm {...p} edit={editPo} onClose={() => setEditPo(null)} changed={changed} />}
    {rejectPo && <Modal eyebrow="PURCHASE ORDER" title={`Reject ${rejectPo.number}`} onClose={() => setRejectPo(null)}>
      <form onSubmit={async e => { e.preventDefault(); await act(() => rejectPurchaseOrder(rejectPo.id, reason, p.user.id), `${rejectPo.number} rejected.`); setRejectPo(null); }}>
        <label>Reason<input value={reason} onChange={e => setReason(e.target.value)} required autoFocus /></label><button className="primary submit" disabled={!reason.trim()}>Reject the order</button></form></Modal>}
    {cancel && <Modal eyebrow="PURCHASE ORDER" title={`Cancel ${cancel.number}`} onClose={() => setCancel(null)}>
      <form onSubmit={async e => { e.preventDefault(); try { await cancelPurchaseOrder(cancel.id, reason, p.user.id); p.onNotice(`${cancel.number} cancelled. Anything already received stays in stock.`); setCancel(null); await changed(); } catch (err) { p.onNotice(msg(err)); } }}>
        <label>Reason<input value={reason} onChange={e => setReason(e.target.value)} required autoFocus /></label><button className="primary submit" disabled={!reason.trim()}>Cancel the order</button></form></Modal>}
  </section>;
}

function useStockItems(onNotice: (m: string) => void) {
  const [items, setItems] = useState<Item[]>([]), [suppliers, setSuppliers] = useState<Party[]>([]);
  useEffect(() => { listItems().then(r => setItems(r.filter(i => i.kind === "stock"))).catch(e => onNotice(msg(e))); getParties("supplier").then(setSuppliers).catch(e => onNotice(msg(e))); }, []);
  return { items, suppliers };
}

function PoForm(p: Props & { onClose: () => void; changed: () => Promise<void>; edit?: { po: PoView; mode: "draft" | "amend" } }) {
  const { items, suppliers } = useStockItems(p.onNotice);
  const [supplier, setSupplier] = useState(""), [date, setDate] = useState(localDate()), [expected, setExpected] = useState(addDays(localDate(), 7)), [note, setNote] = useState(""), [terms, setTerms] = useState(""), [busy, setBusy] = useState(false), [locs, setLocs] = useState<Loc[]>([]), [wh, setWh] = useState("");
  useEffect(() => { listLocations().then(setLocs).catch(() => {}); }, []);
  const ed = p.edit?.po, [rows, setRows] = useState(ed ? ed.lines.map(l => ({ itemId: String(l.itemId), qty: String(l.ordered / 1000), cost: String(l.unitCost) })) : [{ itemId: "", qty: "", cost: "" }]), [why, setWhy] = useState("");
  useEffect(() => { if (ed) { setSupplier(String(ed.supplierId)); setExpected(ed.expectedDate); setTerms(ed.paymentTerms); setNote(ed.note); setWh(ed.locationId ? String(ed.locationId) : ""); } }, []);
  const setRow = (i: number, k: string, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const total = rows.reduce((s, r) => { try { return s + (r.qty && r.cost ? orderLineValue(toMilli(r.qty), num(r.cost)) : 0); } catch { return s; } }, 0);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const lines = rows.filter(x => x.itemId || x.qty || x.cost).map(x => ({ itemId: Number(x.itemId), qtyMilli: toMilli(x.qty), unitCost: num(x.cost) }));
      if (p.edit && ed) {
        if (p.edit.mode === "draft") { await updateDraftPurchaseOrder(ed.id, { expectedDate: expected, paymentTerms: terms, note, lines, userId: p.user.id, locationId: wh ? Number(wh) : null }); p.onNotice(`${ed.number} updated.`); }
        else { const r = await amendPurchaseOrder(ed.id, { reason: why, expectedDate: expected, lines, userId: p.user.id }); p.onNotice(r.reapproval ? `${ed.number} revised (revision ${r.revision}) and sent for approval again.` : `${ed.number} revised (revision ${r.revision}). Send it to the supplier again.`); }
        await p.changed(); p.onClose(); setBusy(false); return;
      }
      const r = await createPurchaseOrder({ supplierId: Number(supplier), orderDate: date, expectedDate: expected, note, paymentTerms: terms, userId: p.user.id, locationId: wh ? Number(wh) : null, lines: rows.filter(x => x.itemId || x.qty || x.cost).map(x => ({ itemId: Number(x.itemId), qtyMilli: toMilli(x.qty), unitCost: num(x.cost) })) });
      p.onNotice(r.stage === "draft" ? `Purchase order ${r.number} saved as a draft. Submit it for approval.` : `Purchase order ${r.number} created and approved.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); }
    setBusy(false);
  }
  return <Modal eyebrow="PURCHASING" title={p.edit ? (p.edit.mode === "amend" ? `Amend ${ed!.number}` : `Edit ${ed!.number}`) : "New purchase order"} onClose={p.onClose} wide>
    <form onSubmit={save}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 16px" }}>
        <label>Supplier<select value={supplier} disabled={!!ed} onChange={e => setSupplier(e.target.value)} required><option value="">Choose supplier</option>{suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Order date<DateField type="date" value={date} disabled={!!ed} onChange={e => setDate(e.target.value)} /></label>
        <label>Expected delivery<DateField type="date" value={expected} onChange={e => setExpected(e.target.value)} /></label></div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 16px" }}><label>Deliver to (warehouse)<select value={wh} disabled={p.edit?.mode === "amend"} onChange={e => setWh(e.target.value)}><option value="">Main store</option>{locs.filter(l => !l.isMain).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label><label>Payment terms (optional)<input value={terms} onChange={e => setTerms(e.target.value)} placeholder="e.g. 30 days" /></label><label>Note (optional)<input value={note} onChange={e => setNote(e.target.value)} /></label></div>
      <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th><th className="right">QUANTITY</th><th className="right">EXPECTED COST EACH (BEFORE VAT)</th><th></th></tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}><td><select value={r.itemId} onChange={e => setRow(i, "itemId", e.target.value)} style={{ minWidth: 200 }}><option value="">Choose item</option>{items.map(it => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}</select></td>
          <td className="right"><input inputMode="decimal" value={r.qty} onChange={e => setRow(i, "qty", e.target.value)} style={{ width: 90, textAlign: "right" }} /></td>
          <td className="right"><input inputMode="decimal" value={r.cost} onChange={e => setRow(i, "cost", e.target.value)} style={{ width: 130, textAlign: "right" }} /></td>
          <td><button type="button" className="delete" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)}><Trash2 size={15} /></button></td></tr>)}</tbody></table></div>
      <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => setRows([...rows, { itemId: "", qty: "", cost: "" }])}><Plus size={15} /> Add line</button>
      <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Expected value: <b>{p.money(total)}</b>. An order records nothing in the books until goods are received.</p>
      {p.edit?.mode === "amend" && <label>Why is the approved order being changed? (kept in the order's history)<input value={why} onChange={e => setWhy(e.target.value)} required /></label>}
      <button className="primary submit" disabled={busy || (p.edit?.mode === "amend" && !why.trim())}>{busy ? "Saving…" : p.edit ? (p.edit.mode === "amend" ? "Save revision" : "Save changes") : "Create order"}</button>
    </form></Modal>;
}

// ---------- goods received ----------
type RRow = { rej?: string; why?: string; poLineId?: number; itemId: string; qty: string; total: string; touched: boolean; name?: string; unit?: string; remaining?: number; unitCost?: number };
function ReceiveForm(p: Props & { po: PoView | null; onClose: () => void; changed: () => Promise<void> }) {
  const { items, suppliers } = useStockItems(p.onNotice);
  const [date, setDate] = useState(localDate()), [due, setDue] = useState(addDays(localDate(), 30)), [supplier, setSupplier] = useState(""), [ref, setRef] = useState(""), [extra, setExtra] = useState(""), [extraNote, setExtraNote] = useState(""), [busy, setBusy] = useState(false);
  const vp = p.vatPrefs;
  const [vat, setVat] = useState<ItemVat>(vp.vatRegistered ? vp.docTreatment : "none"), [includes, setIncludes] = useState(vp.amountIncludesVat);
  const [rows, setRows] = useState<RRow[]>(p.po ? p.po.lines.filter(l => l.remaining > 0).map(l => ({ poLineId: l.id, itemId: String(l.itemId), qty: String(l.remaining / 1000), total: String(orderLineValue(l.remaining, l.unitCost)), touched: false, name: l.name, unit: l.unit, remaining: l.remaining, unitCost: l.unitCost })) : [{ itemId: "", qty: "", total: "", touched: false }]);
  const setRow = (i: number, k: "qty" | "total" | "itemId", v: string) => setRows(rows.map((r, j) => {
    if (j !== i) return r;
    const n = { ...r, [k]: v, touched: r.touched || k === "total" };
    if (k === "qty" && r.unitCost !== undefined && !r.touched) { try { n.total = String(orderLineValue(toMilli(v), r.unitCost)); } catch { /* keep */ } }
    return n;
  }));
  const [locs, setLocs] = useState<Loc[]>([]), [loc, setLoc] = useState(p.po?.locationId ? String(p.po.locationId) : "");
  useEffect(() => { listLocations().then(setLocs).catch(() => {}); }, []);
  const used = rows.filter(r => (r.qty && r.total) || (r.rej && Number(r.rej) > 0)), [excess, setExcess] = useState(false);
  const lineSum = used.reduce((s, r) => s + num(r.total), 0), extraN = num(extra);
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const r = await receiveGoods({ poId: p.po?.id, supplierId: p.po ? undefined : Number(supplier), date, dueDate: due, reference: ref, extraCost: extraN, extraCostNote: extraNote, vatTreatment: vat, vatRate: vp.rate, amountIncludesVat: includes, vatRegistered: vp.vatRegistered, userId: p.user.id, locationId: loc ? Number(loc) : null,
        lines: used.map(x => ({ poLineId: x.poLineId, itemId: Number(x.itemId), qtyMilli: x.qty ? toMilli(x.qty) : 0, lineTotal: num(x.total), rejectedMilli: x.rej ? toMilli(x.rej) : 0, rejectReason: x.why })), approveExcess: excess });
      if (!r.id) { p.onNotice("Rejected goods recorded. Nothing was accepted, so no stock or bill was added."); await p.changed(); p.onClose(); setBusy(false); return; }
      p.onNotice(`${r.number} recorded as ${r.stockReference}. ${r.awaitingInvoice ? "No supplier bill yet: match the invoice under Invoices to match" : `Supplier bill ${r.billNumber}`}; stock added at ${p.money(r.net)} before VAT.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); }
    setBusy(false);
  }
  return <Modal eyebrow="GOODS RECEIVED" title={p.po ? `Receive against ${p.po.number} · ${p.po.supplierName}` : "Receive stock without an order"} onClose={p.onClose} wide>
    <form onSubmit={save}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>Date received<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        {!p.po && <label>Supplier<select value={supplier} onChange={e => setSupplier(e.target.value)} required><option value="">Choose supplier</option>{suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        <label>Bill due date<DateField type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>Receive into<select value={loc} onChange={e => setLoc(e.target.value)}><option value="">Main store</option>{locs.filter(l => !l.isMain).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label>Supplier invoice or delivery note no. (optional)<input value={ref} onChange={e => setRef(e.target.value)} /></label></div>
      <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th>{p.po && <th className="right">STILL DUE</th>}<th className="right">{p.po ? "ACCEPTED INTO STOCK" : "QUANTITY RECEIVED"}</th>{p.po && <th className="right">REJECTED</th>}<th className="right">COST OF ACCEPTED</th>{!p.po && <th></th>}</tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}><td className="description">{r.name ?? <select value={r.itemId} onChange={e => setRow(i, "itemId", e.target.value)} style={{ minWidth: 200 }}><option value="">Choose item</option>{items.map(it => <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>)}</select>}</td>
          {p.po && <td className="right">{fmtQty(r.remaining ?? 0)} {r.unit}</td>}
          <td className="right"><input inputMode="decimal" value={r.qty} onChange={e => setRow(i, "qty", e.target.value)} style={{ width: 90, textAlign: "right" }} placeholder={p.po ? "0 = not yet" : ""} /></td>
          {p.po && <td className="right"><input inputMode="decimal" value={r.rej ?? ""} onChange={e => setRows(rows.map((x, j) => (j === i ? { ...x, rej: e.target.value } : x)))} style={{ width: 70, textAlign: "right" }} />{r.rej && Number(r.rej) > 0 && <input placeholder="Why?" value={r.why ?? ""} onChange={e => setRows(rows.map((x, j) => (j === i ? { ...x, why: e.target.value } : x)))} style={{ width: 120, marginLeft: 6 }} />}</td>}
          <td className="right"><input inputMode="numeric" value={r.total} onChange={e => setRow(i, "total", e.target.value)} style={{ width: 130, textAlign: "right" }} /></td>
          {!p.po && <td><button type="button" className="delete" onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : rows)}><Trash2 size={15} /></button></td>}</tr>)}</tbody></table></div>
      {p.po && can(p.user, "receipt_approve") && <label style={{ flexDirection: "row", gap: 6, marginTop: 10, fontSize: 12 }}><input type="checkbox" checked={excess} onChange={e => setExcess(e.target.checked)} /> I approve accepting more than was ordered if the quantity above is higher</label>}
      {!p.po && <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => setRows([...rows, { itemId: "", qty: "", total: "", touched: false }])}><Plus size={15} /> Add line</button>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>Freight, clearing or handling (optional, TZS)<input inputMode="numeric" value={extra} onChange={e => setExtra(e.target.value)} /></label>
        <label>What it is for<input value={extraNote} onChange={e => setExtraNote(e.target.value)} placeholder="Freight from Dar" /></label></div>
      {vp.vatRegistered && <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <label>VAT on this delivery<select value={vat} onChange={e => setVat(e.target.value as ItemVat)}><option value="standard">Standard rate ({vp.rate}%)</option><option value="zero">Zero-rated</option><option value="exempt">Exempt</option><option value="none">No VAT</option></select></label>
        {vat === "standard" && <label className="check-label"><input type="checkbox" checked={includes} onChange={e => setIncludes(e.target.checked)} /><span><b>Amounts include VAT</b><small>Untick if the amounts are before VAT.</small></span></label>}</div>}
      <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Total for the bill: <b>{p.money(lineSum + extraN)}</b>{extraN > 0 ? ` (lines ${p.money(lineSum)} plus ${p.money(extraN)} extra, shared across the lines and added to stock cost)` : ""}. A supplier bill is raised; pay it from Supplier bills.</p>
      <button className="primary submit" disabled={busy || used.length === 0}>{busy ? "Saving…" : "Record goods received"}</button>
    </form></Modal>;
}

function Receipts(p: Props) {
  const [rows, setRows] = useState<GrnView[]>([]);
  useEffect(() => { listReceipts().then(setRows).catch(e => p.onNotice(msg(e))); }, [p.version]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Goods received notes</h3><p>Every delivery, with the stock movement and supplier bill it created. To undo one, use Reverse on the Stock page.</p></div></div>
    {rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>Nothing received through purchasing yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>GRN</th><th>DATE</th><th>SUPPLIER</th><th>ORDER</th><th>STOCK</th><th>BILL</th><th className="right">TOTAL</th><th className="right">OF WHICH EXTRA COST</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id} style={r.reversed ? { opacity: 0.55 } : undefined}><td className="description">{r.number}{r.reversed ? " (reversed)" : ""}</td><td>{r.date}</td><td>{r.supplierName}</td><td>{r.poNumber || "—"}</td><td>{r.stockReference}</td><td>{r.billNumber || (r.reversed ? "—" : "Awaiting invoice")}</td><td className="right">{p.money(r.total)}</td><td className="right">{r.extraCost ? p.money(r.extraCost) : "—"}</td></tr>)}
      </tbody></table></div>}
  </section>;
}

// ---------- supplier returns ----------
function Returns(p: Props) {
  const [rows, setRows] = useState<ReturnView[]>([]), [form, setForm] = useState(false), [tick, setTick] = useState(0);
  useEffect(() => { listSupplierReturns().then(setRows).catch(e => p.onNotice(msg(e))); }, [p.version, tick]);
  return <section className="panel">
    <div className="panel-head"><div><h3>Supplier returns and debit notes</h3><p>Send stock back and take the credit off what you owe on the supplier's bill. To undo a return, use Reverse on the Stock page.</p></div><button className="primary" onClick={() => setForm(true)}><Plus size={15} /> New return</button></div>
    {rows.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No supplier returns yet.</p> :
      <div className="table-wrap"><table><thead><tr><th>DEBIT NOTE</th><th>DATE</th><th>SUPPLIER</th><th>BILL</th><th>REASON</th><th className="right">CREDIT</th><th className="right">STOCK COST</th><th>STOCK</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.id} style={r.reversed ? { opacity: 0.55 } : undefined}><td className="description">{r.number}{r.reversed ? " (reversed)" : ""}</td><td>{r.date}</td><td>{r.supplierName}</td><td>{r.billNumber}</td><td>{r.reason}</td><td className="right">{p.money(r.gross)}</td><td className="right">{p.money(r.cost)}</td><td>{r.stockReference}</td></tr>)}
      </tbody></table></div>}
    {form && <ReturnForm {...p} onClose={() => setForm(false)} changed={async () => { await p.onChanged(); setTick(t => t + 1); }} />}
  </section>;
}

function ReturnForm(p: Props & { onClose: () => void; changed: () => Promise<void> }) {
  const [bills, setBills] = useState<ReturnableBill[]>([]), [billId, setBillId] = useState(""), [date, setDate] = useState(localDate()), [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
  const [qty, setQty] = useState<Record<number, string>>({}), [credit, setCredit] = useState<Record<number, string>>({}), [confirm, setConfirm] = useState(false);
  useEffect(() => { listReturnableBills().then(setBills).catch(e => p.onNotice(msg(e))); }, []);
  const bill = bills.find(b => String(b.billId) === billId) ?? null;
  const total = bill ? bill.items.reduce((s, i) => s + (qty[i.itemId] ? num(credit[i.itemId] ?? "") : 0), 0) : 0;
  async function go() {
    if (!bill) return; setBusy(true);
    try {
      const r = await createSupplierReturn({ billId: bill.billId, date, reason, userId: p.user.id, lines: bill.items.filter(i => qty[i.itemId]).map(i => ({ itemId: i.itemId, qtyMilli: toMilli(qty[i.itemId]), credit: num(credit[i.itemId] ?? "") })) });
      p.onNotice(`Debit note ${r.number}: ${p.money(r.gross)} credited on ${bill.number}.`); await p.changed(); p.onClose();
    } catch (err) { p.onNotice(msg(err)); setConfirm(false); }
    setBusy(false);
  }
  return <Modal eyebrow="SUPPLIER RETURN" title="Return stock to a supplier" onClose={p.onClose} wide>
    <form onSubmit={e => { e.preventDefault(); setConfirm(true); }}>
      {bills.length === 0 ? <p style={{ fontSize: 12, color: "#8995a3" }}>No open supplier bills from received stock. Returns are credited against a bill that still has a balance. If the bill is already paid, ask the supplier for a refund and record it as a normal receipt.</p> : <>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "0 16px" }}>
          <label>Supplier bill<select value={billId} onChange={e => { setBillId(e.target.value); setQty({}); setCredit({}); }} required><option value="">Choose bill</option>{bills.map(b => <option key={b.billId} value={b.billId}>{b.number} · {b.supplierName} · {b.date} · owes {p.money(b.outstanding)}</option>)}</select></label>
          <label>Date returned<DateField type="date" value={date} onChange={e => setDate(e.target.value)} /></label></div>
        {bill && <>
          <div className="table-wrap" style={{ marginTop: 14 }}><table><thead><tr><th>ITEM</th><th className="right">COULD GO BACK</th><th className="right">QUANTITY RETURNED</th><th className="right">CREDIT FROM SUPPLIER{bill.vatTreatment === "standard" && bill.includesVat ? " (INCL. VAT)" : ""}</th></tr></thead><tbody>
            {bill.items.map(i => <tr key={i.itemId}><td className="description">{i.name}</td><td className="right">{fmtQty(i.available)} {i.unit}</td>
              <td className="right"><input inputMode="decimal" value={qty[i.itemId] ?? ""} onChange={e => setQty({ ...qty, [i.itemId]: e.target.value })} style={{ width: 90, textAlign: "right" }} /></td>
              <td className="right"><input inputMode="numeric" value={credit[i.itemId] ?? ""} onChange={e => setCredit({ ...credit, [i.itemId]: e.target.value })} style={{ width: 130, textAlign: "right" }} /></td></tr>)}</tbody></table></div>
          <label>Reason<input value={reason} onChange={e => setReason(e.target.value)} placeholder="Damaged, wrong item, expired…" required /></label>
          <p style={{ fontSize: 12, color: "#718094", marginTop: 12 }}>Credit: <b>{p.money(total)}</b> of {p.money(bill.outstanding)} still owed. Stock leaves at its own average cost; if the credit is different, the difference goes to Cost of Goods Sold.</p></>}
        <button className="primary submit" disabled={busy || !bill || total <= 0 || !reason.trim()}>{busy ? "Saving…" : "Record return"}</button></>}
    </form>
    {confirm && <Confirm title="Record this return?" message={`This takes ${p.money(total)} off ${bill?.number} and removes the stock. You can undo it from the Stock page.`} yes="Record return" onYes={go} onNo={() => setConfirm(false)} />}
  </Modal>;
}

// ---------- supplier statements ----------
function Statements(p: Props) {
  const [suppliers, setSuppliers] = useState<Party[]>([]), [sid, setSid] = useState(""), [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`), [to, setTo] = useState(localDate()), [st, setSt] = useState<SupplierStatement | null>(null);
  useEffect(() => { getParties("supplier", true).then(setSuppliers).catch(e => p.onNotice(msg(e))); }, []);
  useEffect(() => { if (!sid) { setSt(null); return; } getSupplierStatement(Number(sid), from, to).then(setSt).catch(e => p.onNotice(msg(e))); }, [sid, from, to, p.version]);
  const name = suppliers.find(s => String(s.id) === sid)?.name ?? "";
  return <section className="panel">
    <div className="panel-head"><div><h3>Supplier statement</h3><p>What you were billed, what you paid or were credited, and what you owe, as at the end date. Use it to check a supplier's own statement.</p></div>
      {st && <button className="secondary" onClick={() => downloadCsv(`statement-${name.replace(/[^A-Za-z0-9]+/g, "-")}-${from}-to-${to}.csv`, statementCsv(name, st))}><Download size={14} /> Export CSV</button>}</div>
    <div className="table-actions wrap" style={{ marginBottom: 12 }}>
      <label className="filter-date">Supplier<select value={sid} onChange={e => setSid(e.target.value)}><option value="">Choose supplier</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="filter-date">From<DateField type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="filter-date">To<DateField type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div>
    {!st ? <p style={{ fontSize: 12, color: "#8995a3" }}>Choose a supplier.</p> : <>
      <div className="table-wrap"><table><thead><tr><th>DATE</th><th>TYPE</th><th>REFERENCE</th><th>DESCRIPTION</th><th className="right">BILLED</th><th className="right">PAID / CREDITED</th><th className="right">YOU OWE</th></tr></thead><tbody>
        <tr><td colSpan={6} className="description">Opening balance</td><td className="right amount">{p.money(st.opening)}</td></tr>
        {st.lines.map((l, i) => <tr key={i}><td>{l.date}</td><td>{l.kind === "bill" ? "Bill" : l.kind === "debit_note" ? "Debit note" : "Payment"}</td><td className="description">{l.ref}</td><td>{l.description}</td><td className="right">{l.charge ? p.money(l.charge) : ""}</td><td className="right">{l.credit ? p.money(l.credit) : ""}</td><td className="right">{p.money(l.balance)}</td></tr>)}
        <tr><td colSpan={4} className="description">Closing balance at {st.to}</td><td className="right amount">{p.money(st.totalCharges)}</td><td className="right amount">{p.money(st.totalCredits)}</td><td className="right amount">{p.money(st.closing)}</td></tr>
      </tbody></table></div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))", gap: 10, marginTop: 14 }}>
        {([["Current", st.aging.current], ["1–30 days late", st.aging.d1_30], ["31–60", st.aging.d31_60], ["61–90", st.aging.d61_90], ["Over 90", st.aging.d90plus]] as Array<[string, number]>).map(([l, v]) => <div key={l} style={{ border: "1px solid #eef1f4", borderRadius: 8, padding: "9px 11px" }}><div style={{ fontSize: 10, color: "#718094" }}>{l}</div><div style={{ font: "700 13px var(--ui)", color: "#243448", marginTop: 3 }}>{p.money(v)}</div></div>)}</div></>}
  </section>;
}

// ---------- on order and three-way matching ----------
function printPo(o: PoView, money: (n: number) => string) {
  const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
  const rows = o.lines.map(l => `<tr><td>${esc(l.name)}</td><td style="text-align:right">${fmtQty(l.ordered)} ${esc(l.unit)}</td><td style="text-align:right">${money(l.unitCost)}</td><td style="text-align:right">${money(l.value)}</td></tr>`).join("");
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(o.number)}</title><style>body{font:13px sans-serif;margin:24px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ccc;padding:6px;text-align:left}h1{font-size:20px}</style>
<h1>PURCHASE ORDER ${esc(o.number)}</h1><p>Supplier: <b>${esc(o.supplierName)}</b><br>Order date: ${o.orderDate}<br>Expected delivery: ${o.expectedDate}<br>Deliver to: ${esc(o.locationName)}${o.paymentTerms ? `<br>Payment terms: ${esc(o.paymentTerms)}` : ""}${o.createdByName ? `<br>Ordered by: ${esc(o.createdByName)}` : ""}${o.approvedByName ? `<br>Approved by: ${esc(o.approvedByName)}` : ""}</p>
<table><thead><tr><th>Item</th><th style="text-align:right">Quantity</th><th style="text-align:right">Unit cost</th><th style="text-align:right">Value</th></tr></thead><tbody>${rows}</tbody></table><p style="text-align:right"><b>Total order value: ${money(o.value)}</b> (before VAT)</p>${o.note ? `<p>Note: ${esc(o.note)}</p>` : ""}`;
  showPrintPreview(o.number, html);
}
function OnOrder(p: Props) {
  const [oo, setOo] = useState<Awaited<ReturnType<typeof getOnOrder>>>([]), [m, setM] = useState<Awaited<ReturnType<typeof getPoMatching>>>([]), [dis, setDis] = useState<Awaited<ReturnType<typeof listDiscrepancies>>>([]);
  useEffect(() => { Promise.all([getOnOrder(), getPoMatching(), listDiscrepancies(50)]).then(([a, b, c]) => { setOo(a); setM(b); setDis(c); }).catch(e => p.onNotice(msg(e))); }, [p.version]);
  return <>
    <section className="panel"><div className="panel-head"><div><h3>On order</h3><p>Quantities on approved orders that have not been delivered yet. This is not stock: available stock only rises when goods are received and accepted.</p></div></div>
      <div className="table-wrap"><table><thead><tr><th>ITEM</th><th className="right">AVAILABLE NOW</th><th className="right">ON ORDER</th><th className="right">AVAILABLE + ON ORDER</th><th>ORDERS</th></tr></thead><tbody>
        {oo.map(r => <tr key={r.itemId}><td>{r.name}</td><td className="right">{fmtQty(r.onHand)} {r.unit}</td><td className="right">{fmtQty(r.onOrder)}</td><td className="right">{fmtQty(r.onHand + r.onOrder)}</td><td>{r.orders.join(", ")}</td></tr>)}
        {!oo.length && <tr><td colSpan={5} className="muted">Nothing is on order.</td></tr>}</tbody></table></div></section>
    <section className="panel"><div className="panel-head"><div><h3>Order, delivery and charge matched</h3><p>For every order with a delivery: what was ordered, what was accepted and rejected, and whether the price paid is in line with the order. A flag is a prompt to check, not an error. Each delivery also raises the supplier bill, so you can see its GRN and bill numbers here.</p></div></div>
      {m.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>No deliveries yet.</p> : m.map(o => <div key={o.id} style={{ borderBottom: "1px solid #e4e9ee", padding: "8px 0" }}>
        <b>{o.number}</b> · {o.supplierName} · {o.status} <span className="muted" style={{ fontSize: 12 }}>· {o.grns.join(", ")}{o.bills.length ? ` · bills ${o.bills.join(", ")}` : ""}</span>
        <table style={{ marginTop: 4 }}><thead><tr><th>ITEM</th><th className="right">ORDERED</th><th className="right">ACCEPTED</th><th className="right">REJECTED</th><th className="right">OUTSTANDING</th><th>CHECK</th></tr></thead><tbody>
          {o.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="right">{fmtQty(l.ordered)}</td><td className="right">{fmtQty(l.accepted)}</td><td className="right">{l.rejected ? fmtQty(l.rejected) : "—"}</td><td className="right">{fmtQty(l.outstanding)}</td><td style={{ color: l.flags.length ? "#b7791f" : "#15936e" }}>{l.flags.length ? l.flags.join("; ") : "OK"}</td></tr>)}</tbody></table></div>)}</section>
    {dis.length > 0 && <section className="panel"><h3>Rejected and extra deliveries</h3><div className="table-wrap"><table><thead><tr><th>DATE</th><th>ORDER</th><th>GRN</th><th>ITEM</th><th>TYPE</th><th className="right">QTY</th><th>REASON</th><th>RECORDED BY</th><th>APPROVED BY</th></tr></thead><tbody>
      {dis.map(x => <tr key={x.id}><td>{x.created_at.slice(0, 10)}</td><td>{x.po}</td><td>{x.grn ?? "—"}</td><td>{x.item}</td><td>{x.kind === "rejected" ? "Rejected" : "Extra accepted"}</td><td className="right">{fmtQty(x.qty_milli)}</td><td>{x.reason}</td><td>{x.by ?? ""}</td><td>{x.approver ?? ""}</td></tr>)}</tbody></table></div></section>}
  </>;
}

// ---------- invoices to match (GRNI) ----------
function Invoices(p: Props) {
  const [list, setList] = useState<Awaited<ReturnType<typeof listUnverified>>>([]), [sel, setSel] = useState<(typeof list)[number] | null>(null), [tick, setTick] = useState(0);
  useEffect(() => { listUnverified().then(setList).catch(e => p.onNotice(msg(e))); }, [p.version, tick]);
  const [f, setF] = useState({ no: "", date: localDate(), due: addDays(localDate(), 30), amount: "", vat: "none" as "none" | "standard", rate: "18", includes: true, approve: false });
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!sel) return;
    try {
      const r = await verifyInvoice({ grnId: sel.id, invoiceNo: f.no, invoiceDate: f.date, dueDate: f.due, amount: num(f.amount), vatTreatment: f.vat, vatRate: Number(f.rate) || 0, amountIncludesVat: f.includes, approveVariance: f.approve, userId: p.user.id });
      p.onNotice(`Invoice ${f.no} matched to ${sel.number}. Supplier bill ${r.billNumber}${r.variance ? `; price difference of ${p.money(Math.abs(r.variance))} ${r.variance > 0 ? "above" : "below"} the goods received` : ""}.`); setSel(null); setTick(t => t + 1); await p.onChanged();
    } catch (err) { p.onNotice(msg(err)); }
  }
  return <section className="panel"><div className="panel-head"><div><h3>Invoices to match</h3><p>Deliveries received and held as “goods received not invoiced”. When the supplier’s invoice arrives, match it here: the supplier bill is posted, VAT is recorded and any price difference is shown. This list is empty unless the invoice-verification setting is switched on in Purchase orders.</p></div></div>
    <div className="table-wrap"><table><thead><tr><th>GRN</th><th>DATE</th><th>SUPPLIER</th><th>ORDER</th><th className="right">RECEIVED (BEFORE VAT)</th><th></th></tr></thead><tbody>
      {list.map(g => <tr key={g.id}><td>{g.number}</td><td>{g.date}</td><td>{g.supplierName}</td><td>{g.poNumber || "—"}</td><td className="right">{p.money(g.accruedNet)}</td><td className="right">{can(p.user, "verifybills") && <button className="text-button" onClick={() => { setSel(g); setF({ ...f, no: g.reference, amount: "", approve: false }); }}>Match invoice</button>}</td></tr>)}
      {!list.length && <tr><td colSpan={6} className="muted">Nothing is waiting for an invoice.</td></tr>}</tbody></table></div>
    {sel && <Modal eyebrow="SUPPLIER INVOICE" title={`Match invoice to ${sel.number}`} onClose={() => setSel(null)}>
      <form onSubmit={save}><p style={{ fontSize: 12 }}>Goods received from {sel.supplierName}: <b>{p.money(sel.accruedNet)}</b> before VAT.</p>
        <label>Supplier invoice number<input value={f.no} onChange={e => setF({ ...f, no: e.target.value })} required /></label>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}><label>Invoice date<DateField type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label><label>Due date<DateField type="date" value={f.due} onChange={e => setF({ ...f, due: e.target.value })} /></label></div>
        <label>Invoice amount (TZS, as printed)<input inputMode="numeric" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} required /></label>
        <label>VAT on the invoice<select value={f.vat} onChange={e => setF({ ...f, vat: e.target.value as "none" | "standard" })}><option value="none">No VAT</option><option value="standard">Standard VAT</option></select></label>
        {f.vat === "standard" && <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}><label>Rate %<input inputMode="decimal" value={f.rate} onChange={e => setF({ ...f, rate: e.target.value })} /></label><label>Amount includes VAT<select value={f.includes ? "y" : "n"} onChange={e => setF({ ...f, includes: e.target.value === "y" })}><option value="y">Yes</option><option value="n">No, VAT is added</option></select></label></div>}
        {can(p.user, "receipt_approve") && <label style={{ flexDirection: "row", gap: 6, fontSize: 12 }}><input type="checkbox" checked={f.approve} onChange={e => setF({ ...f, approve: e.target.checked })} /> I approve a price difference above the allowed percentage</label>}
        <button className="primary submit">Post supplier bill</button></form></Modal>}
  </section>;
}
