// Purchasing: purchase orders, goods received notes (GRN), supplier returns with debit notes, and supplier statements.
// Every posting goes through the existing paths (supplier bills, payments, journals, stock events) inside ONE database transaction, so
// orders, stock and the ledger cannot drift apart.
//   Goods received  = the normal "Receive stock" posting (Dr Inventory, Dr Input VAT, Cr Accounts Payable) plus a GRN record and PO tracking.
//   Debit note      = a credit against the supplier's bill: Dr Accounts Payable, Cr Inventory (at stock cost), Cr Input VAT, difference to Cost of Goods Sold.
//                     It is stored as a payment of the bill (account "1200") so supplier balances, ageing and reconciliation keep agreeing with the ledger.
import { db, withTransaction, insertedId } from "./db.ts";
import type { Conn } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { getDocuments } from "./parties.ts";
import { insertJournal } from "./ledger.ts";
import type { IntegrityCheck } from "./ledger.ts";
import { receiveStockTx, newStockEvent, linkStockEvent, applyMove, getStockItems, needItem, auditStock, checkDate } from "./itemsDb.ts";
import type { ItemVat } from "./itemsCalc.ts";
import { allocate, fmtQty, issueValue } from "./itemsCalc.ts";
import { GRN_PREFIX, PO_PREFIX, DN_PREFIX, addLandedCost, buildSupplierStatement, checkReceiptQty, checkReturnQty, creditSplit, debitNoteLines, orderLineValue, pad, poStatus } from "./purchasingLogic.ts";
import type { PoStatus, SupplierStatement } from "./purchasingLogic.ts";
import { createDocument } from "./parties.ts";
import { vatFromEntered } from "./vat.ts";
import { approvalNeeded, canReceive, checkApprover, checkDelivery, displayStatus, matchLine, netOfEntered } from "./poControl.ts";
import type { MatchRow, Stage } from "./poControl.ts";
import { hasPerm, parsePerms } from "./permissions.ts";
import { initialiseLocations } from "./locationDb.ts";
import type { Perm } from "./permissions.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const audit = (tx: Conn, type: string, entity: string, id: number | string, details: unknown) => tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES(?,?,?,?)", [type, entity, String(id), JSON.stringify(details)]);
async function nextNumber(tx: Conn, table: string, prefix: string) {
  const r = await tx.select<Array<{ n: number }>>(`SELECT COALESCE(MAX(id),0)+1 AS n FROM ${table}`);
  return pad(prefix, r[0]?.n ?? 1);
}

export async function initialisePurchasing() {
  const d = await db();
  await initialiseLocations();
  await d.execute(`CREATE TABLE IF NOT EXISTS purchase_orders(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,supplier_id INTEGER NOT NULL REFERENCES parties(id),order_date TEXT NOT NULL,expected_date TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1)),cancel_reason TEXT NOT NULL DEFAULT '',created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS purchase_order_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,po_id INTEGER NOT NULL REFERENCES purchase_orders(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),unit_cost_tzs REAL NOT NULL DEFAULT 0 CHECK(unit_cost_tzs>=0))`);
  await d.execute(`CREATE TABLE IF NOT EXISTS goods_receipts(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,po_id INTEGER REFERENCES purchase_orders(id),event_id INTEGER NOT NULL REFERENCES stock_events(id),supplier_id INTEGER NOT NULL REFERENCES parties(id),receipt_date TEXT NOT NULL,bill_id INTEGER REFERENCES documents(id),supplier_ref TEXT NOT NULL DEFAULT '',extra_cost_tzs INTEGER NOT NULL DEFAULT 0,extra_cost_note TEXT NOT NULL DEFAULT '',created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS goods_receipt_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,receipt_id INTEGER NOT NULL REFERENCES goods_receipts(id),po_line_id INTEGER REFERENCES purchase_order_lines(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),line_total_tzs INTEGER NOT NULL CHECK(line_total_tzs>0))`);
  await d.execute(`CREATE TABLE IF NOT EXISTS supplier_returns(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,bill_id INTEGER NOT NULL REFERENCES documents(id),supplier_id INTEGER NOT NULL REFERENCES parties(id),event_id INTEGER NOT NULL REFERENCES stock_events(id),payment_id INTEGER NOT NULL REFERENCES doc_payments(id),return_date TEXT NOT NULL,reason TEXT NOT NULL,net_tzs INTEGER NOT NULL,vat_tzs INTEGER NOT NULL,gross_tzs INTEGER NOT NULL,cost_tzs INTEGER NOT NULL,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS supplier_return_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,return_id INTEGER NOT NULL REFERENCES supplier_returns(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),credit_tzs INTEGER NOT NULL,cost_tzs INTEGER NOT NULL)`);
  const poCols = (await d.select<Array<{ name: string }>>("PRAGMA table_info(purchase_orders)")).map(c => c.name);
  for (const [col, ddl] of [["stage", "TEXT NOT NULL DEFAULT 'approved'"], ["payment_terms", "TEXT NOT NULL DEFAULT ''"], ["submitted_by", "INTEGER"], ["approved_by", "INTEGER"], ["approved_at", "TEXT"], ["sent_at", "TEXT"], ["sent_by", "INTEGER"], ["revision", "INTEGER NOT NULL DEFAULT 0"], ["return_note", "TEXT NOT NULL DEFAULT ''"], ["location_id", "INTEGER"]] as const)
    if (!poCols.includes(col)) await d.execute(`ALTER TABLE purchase_orders ADD COLUMN ${col} ${ddl}`); // orders made before approval existed stay "approved"
  const grnCols = (await d.select<Array<{ name: string }>>("PRAGMA table_info(goods_receipts)")).map(c => c.name);
  for (const [col, ddl] of [["grni", "INTEGER NOT NULL DEFAULT 0"], ["accrued_net_tzs", "INTEGER NOT NULL DEFAULT 0"], ["vat_treatment", "TEXT"], ["vat_rate", "REAL"], ["includes_vat", "INTEGER"], ["verified_by", "INTEGER"], ["verified_at", "TEXT"], ["invoice_ref", "TEXT NOT NULL DEFAULT ''"], ["location_id", "INTEGER"]] as const)
    if (!grnCols.includes(col)) await d.execute(`ALTER TABLE goods_receipts ADD COLUMN ${col} ${ddl}`);
  await d.execute(`CREATE TABLE IF NOT EXISTS purchase_requisitions(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,requester_id INTEGER,item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),reason TEXT NOT NULL,required_date TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','converted','rejected','cancelled')),po_id INTEGER REFERENCES purchase_orders(id),reviewed_by INTEGER,review_note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS po_revisions(id INTEGER PRIMARY KEY AUTOINCREMENT,po_id INTEGER NOT NULL REFERENCES purchase_orders(id),rev_no INTEGER NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,reason TEXT NOT NULL,reapproval INTEGER NOT NULL DEFAULT 0,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS po_discrepancies(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,po_id INTEGER NOT NULL REFERENCES purchase_orders(id),grn_id INTEGER REFERENCES goods_receipts(id),po_line_id INTEGER REFERENCES purchase_order_lines(id),item_id INTEGER NOT NULL REFERENCES items(id),kind TEXT NOT NULL CHECK(kind IN ('rejected','excess')),qty_milli INTEGER NOT NULL CHECK(qty_milli>0),reason TEXT NOT NULL DEFAULT '',approved_by INTEGER,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_po_disc_po ON po_discrepancies(po_id)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_po_lines_po ON purchase_order_lines(po_id)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_grn_lines_pol ON goods_receipt_lines(po_line_id)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_sr_bill ON supplier_returns(bill_id)");
}

// ---------- purchase orders ----------
export async function getGrniMode(): Promise<boolean> {
  const biz = await getActiveBusiness(), r = await (await db()).select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='grni_mode'", [biz.id]);
  return r[0]?.value === "on";
}
/** On: goods received are accrued to GRNI and the supplier bill is posted when the invoice is verified. Off (default): the bill is raised at receipt. Deliveries already made keep the treatment they were made under. */
export async function setGrniMode(on: boolean, userId?: number) {
  const biz = await getActiveBusiness(), d = await db();
  await d.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,'grni_mode',?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, on ? "on" : "off"]);
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('UPDATE','grni_mode',?,?)", [String(biz.id), JSON.stringify({ on, by: userId ?? null })]);
}
/** Checks the signed-in user's right in the database layer, not only on screen. No user id = internal call (older tests, imports). */
async function needRight(tx: Conn, userId: number | undefined, perm: Perm, what: string): Promise<{ id: number; role: string } | null> {
  if (userId === undefined) return null;
  const u = (await tx.select<Array<{ id: number; role: string; perms: string; active: number }>>("SELECT id,role,perms,is_active active FROM users WHERE id=?", [userId]))[0];
  if (!u || !u.active) throw new Error("That user cannot do this.");
  if (u.perms.includes("@accountant")) throw new Error("An accountant can look but not change anything.");
  if (!hasPerm({ role: u.role as never, perms: parsePerms(u.perms) }, perm)) throw new Error(`You do not have the right to ${what}.`);
  return { id: u.id, role: u.role };
}
export async function getApprovalLimit(): Promise<number | null> {
  const biz = await getActiveBusiness(), r = await (await db()).select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='po_approval_limit'", [biz.id]);
  const v = r[0]?.value; return v === undefined || v === "" || v === "off" ? null : Number(v);
}
/** null switches approval off (orders are approved as soon as they are created). 0 means every order needs approval. */
export async function setApprovalLimit(limit: number | null, userId?: number) {
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error("Enter a limit in whole TZS, or leave it empty to switch approval off.");
  const biz = await getActiveBusiness(), d = await db();
  await d.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,'po_approval_limit',?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, limit === null ? "off" : String(limit)]);
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('UPDATE','po_approval_limit',?,?)", [String(biz.id), JSON.stringify({ limit, by: userId ?? null })]);
}
async function poValue(tx: Conn, poId: number) {
  const ls = await tx.select<Array<{ qty_milli: number; unit_cost_tzs: number }>>("SELECT qty_milli,unit_cost_tzs FROM purchase_order_lines WHERE po_id=?", [poId]);
  return ls.reduce((a, l) => a + orderLineValue(l.qty_milli, Number(l.unit_cost_tzs)), 0);
}
async function loadPo(tx: Conn, id: number, bizId: number) {
  const po = (await tx.select<Array<{ number: string; stage: Stage; cancelled: number; created_by: number | null; sent_at: string | null }>>("SELECT number,stage,cancelled,created_by,sent_at FROM purchase_orders WHERE id=? AND business_id=?", [id, bizId]))[0];
  if (!po) throw new Error("Purchase order not found."); if (po.cancelled) throw new Error(`${po.number} is cancelled.`); return po;
}
/** A draft goes to an approver. */
export async function submitPurchaseOrder(id: number, userId?: number) {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "purchasing", "submit purchase orders"); const po = await loadPo(tx, id, biz.id);
    if (po.stage !== "draft") throw new Error(`${po.number} is not a draft.`);
    await tx.execute("UPDATE purchase_orders SET stage='pending',submitted_by=? WHERE id=?", [userId ?? null, id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, stage: "pending", by: userId ?? null });
  });
}
export async function approvePurchaseOrder(id: number, userId?: number) {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const po = await loadPo(tx, id, biz.id); if (po.stage !== "pending") throw new Error(`${po.number} is not waiting for approval.`);
    const sub = (await tx.select<Array<{ submitted_by: number | null }>>("SELECT submitted_by FROM purchase_orders WHERE id=?", [id]))[0]?.submitted_by ?? null;
    let canApprove = true, role: string | undefined; try { const u = await needRight(tx, userId, "po_approve", "approve purchase orders"); role = u?.role; } catch { canApprove = false; }
    if (userId !== undefined && canApprove && !role) role = (await tx.select<Array<{ role: string }>>("SELECT role FROM users WHERE id=?", [userId]))[0]?.role;
    const bad = userId === undefined ? null : checkApprover({ approverId: userId, approverRole: role, canApprove, creatorId: po.created_by }) ?? (sub !== null && sub === userId && role !== "owner" ? "You cannot approve an order you submitted or amended. Ask another approver." : null); if (bad) throw new Error(bad);
    await tx.execute("UPDATE purchase_orders SET stage='approved',approved_by=?,approved_at=datetime('now','localtime') WHERE id=?", [userId ?? null, id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, stage: "approved", by: userId ?? null });
  });
}
export async function rejectPurchaseOrder(id: number, reason: string, userId?: number) {
  if (!reason.trim()) throw new Error("A reason is required.");
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "po_approve", "reject purchase orders"); const po = await loadPo(tx, id, biz.id); if (po.stage !== "pending") throw new Error(`${po.number} is not waiting for approval.`);
    await tx.execute("UPDATE purchase_orders SET stage='rejected',cancelled=1,cancel_reason=? WHERE id=?", [`Rejected: ${reason.trim()}`, id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, stage: "rejected", reason: reason.trim(), by: userId ?? null });
  });
}
/** Records that the official order was printed or emailed to the supplier. */
export async function markPoSent(id: number, userId?: number) {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "po_send", "send purchase orders"); const po = await loadPo(tx, id, biz.id);
    if (po.stage !== "approved") throw new Error(`${po.number} must be approved before it is sent.`);
    await tx.execute("UPDATE purchase_orders SET sent_at=COALESCE(sent_at,datetime('now','localtime')),sent_by=COALESCE(sent_by,?) WHERE id=?", [userId ?? null, id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, sent: true, by: userId ?? null });
  });
}

export type PoLineInput = { itemId: number; qtyMilli: number; unitCost: number };
export type PoInput = { supplierId: number; orderDate: string; expectedDate: string; note?: string; paymentTerms?: string; lines: PoLineInput[]; userId?: number; locationId?: number | null };
/** Which stock location receives the goods. The main store is stored as NULL (it has no rows of its own). */
async function placeTx(tx: Conn, bizId: number, locationId: number | null | undefined): Promise<number | null> {
  if (!locationId) return null;
  const l = (await tx.select<Array<{ id: number; is_main: number; is_active: number }>>("SELECT id,is_main,is_active FROM stock_locations WHERE id=? AND business_id=?", [locationId, bizId]))[0];
  if (!l || !l.is_active) throw new Error("Choose an active warehouse or stock location.");
  return l.is_main ? null : l.id;
}
async function checkPoLines(tx: Conn, bizId: number, lines: PoLineInput[]) {
  if (!lines.length) throw new Error("Add at least one item to the order.");
  const items = await getStockItems(tx, bizId, lines.map(l => l.itemId)), seen = new Set<number>();
  for (const l of lines) {
    const it = needItem(items, l.itemId);
    if (it.kind !== "stock") throw new Error(`${it.name} is not a stock item.`);
    if (seen.has(l.itemId)) throw new Error(`${it.name} is on the order twice. Combine the quantities.`);
    seen.add(l.itemId);
    if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli <= 0) throw new Error(`Enter the quantity of ${it.name}.`);
    if (!Number.isFinite(l.unitCost) || l.unitCost < 0) throw new Error(`Enter the expected cost per ${it.unit} of ${it.name}.`);
  }
}
async function approvalLimitTx(tx: Conn, bizId: number): Promise<number | null> {
  const lim = (await tx.select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='po_approval_limit'", [bizId]))[0]?.value;
  return lim === undefined || lim === "" || lim === "off" ? null : Number(lim);
}
async function createPoTx(tx: Conn, biz: { id: number }, input: PoInput) {
  const sup = (await tx.select<Array<{ kind: string; is_active: number; name: string }>>("SELECT kind,is_active,name FROM parties WHERE id=?", [input.supplierId]))[0];
  if (!sup || sup.kind !== "supplier" || !sup.is_active) throw new Error("Choose an active supplier.");
  await checkPoLines(tx, biz.id, input.lines);
  await needRight(tx, input.userId, "purchasing", "create purchase orders");
  const limit = await approvalLimitTx(tx, biz.id), value = input.lines.reduce((a, l) => a + orderLineValue(l.qtyMilli, l.unitCost), 0), stage: Stage = approvalNeeded(value, limit) ? "draft" : "approved";
  const number = await nextNumber(tx, "purchase_orders", PO_PREFIX);
  const ins = await tx.execute("INSERT INTO purchase_orders(business_id,number,supplier_id,order_date,expected_date,note,payment_terms,stage,created_by,location_id) VALUES(?,?,?,?,?,?,?,?,?,?)", [biz.id, number, input.supplierId, input.orderDate, input.expectedDate, (input.note ?? "").trim(), (input.paymentTerms ?? "").trim(), stage, input.userId ?? null, await placeTx(tx, biz.id, input.locationId)]);
  const id = insertedId(ins, "purchase order");
  for (const l of input.lines) await tx.execute("INSERT INTO purchase_order_lines(po_id,item_id,qty_milli,unit_cost_tzs) VALUES(?,?,?,?)", [id, l.itemId, l.qtyMilli, l.unitCost]);
  await audit(tx, "CREATE", "purchase_order", id, { number, supplier: sup.name, lines: input.lines.length, value, stage, by: input.userId ?? null });
  return { id, number, stage };
}
export async function createPurchaseOrder(input: PoInput) {
  checkDate(input.orderDate); checkDate(input.expectedDate);
  if (input.expectedDate < input.orderDate) throw new Error("The expected delivery date cannot be before the order date.");
  const biz = await getActiveBusiness();
  return withTransaction(tx => createPoTx(tx, biz, input));
}

export async function cancelPurchaseOrder(id: number, reason: string, userId?: number) {
  if (!reason.trim()) throw new Error("A reason is required.");
  await withTransaction(async tx => {
    await needRight(tx, userId, "purchasing", "cancel purchase orders");
    const po = (await tx.select<Array<{ number: string; cancelled: number }>>("SELECT number,cancelled FROM purchase_orders WHERE id=?", [id]))[0];
    if (!po) throw new Error("Purchase order not found.");
    if (po.cancelled) throw new Error("This order is already cancelled.");
    await tx.execute("UPDATE purchase_orders SET cancelled=1,cancel_reason=? WHERE id=?", [reason.trim(), id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, cancelled: true, reason: reason.trim() });
  });
}

export type PoLineView = { id: number; itemId: number; name: string; unit: string; ordered: number; received: number; remaining: number; unitCost: number; value: number };
export type PoView = { locationId: number | null; locationName: string; revision: number; returnNote: string; receivedValue: number; outstandingValue: number; invoiceStatus: string; stage: Stage; sent: boolean; sentAt: string; paymentTerms: string; createdBy: number | null; createdByName: string; approvedByName: string; shown: { key: string; label: string }; rejected: number; id: number; number: string; supplierId: number; supplierName: string; orderDate: string; expectedDate: string; note: string; status: PoStatus; value: number; late: boolean; lines: PoLineView[] };
export async function listPurchaseOrders(today: string): Promise<PoView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const pos = await d.select<Array<{ id: number; number: string; supplier_id: number; name: string; order_date: string; expected_date: string; note: string; cancelled: number; stage: Stage; sent_at: string | null; payment_terms: string; created_by: number | null; cname: string | null; aname: string | null; revision: number; return_note: string; location_id: number | null; lname: string | null }>>(
    `SELECT o.location_id,l.name lname,o.id,o.number,o.supplier_id,p.name,o.order_date,o.expected_date,o.note,o.cancelled,o.stage,o.sent_at,o.payment_terms,o.created_by,c.name cname,a.name aname,o.revision,o.return_note
       FROM purchase_orders o JOIN parties p ON p.id=o.supplier_id LEFT JOIN users c ON c.id=o.created_by LEFT JOIN users a ON a.id=o.approved_by LEFT JOIN stock_locations l ON l.id=o.location_id WHERE o.business_id=? ORDER BY o.id DESC LIMIT 300`, [biz.id]);
  const inv = new Map((await d.select<Array<{ po_id: number; n: number; w: number }>>(`SELECT r.po_id,COUNT(*) n,SUM(CASE WHEN r.grni=1 AND (x.id IS NULL OR jx.status<>'posted') THEN 1 ELSE 0 END) w FROM goods_receipts r JOIN stock_events e ON e.id=r.event_id LEFT JOIN documents x ON x.id=r.bill_id LEFT JOIN journal_entries jx ON jx.id=x.journal_entry_id WHERE r.po_id IS NOT NULL AND e.voided=0 AND r.business_id=? GROUP BY r.po_id`, [biz.id])).map(r => [Number(r.po_id), r]));
  const rej = new Map((await d.select<Array<{ po_id: number; q: number }>>("SELECT po_id,SUM(qty_milli) q FROM po_discrepancies WHERE kind='rejected' GROUP BY po_id")).map(r => [Number(r.po_id), Number(r.q)]));
  const lines = await d.select<Array<{ id: number; po_id: number; item_id: number; name: string; unit: string; qty_milli: number; unit_cost_tzs: number; received: number }>>(
    `SELECT l.id,l.po_id,l.item_id,i.name,i.unit,l.qty_milli,l.unit_cost_tzs,
       COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0) received
     FROM purchase_order_lines l JOIN items i ON i.id=l.item_id JOIN purchase_orders o ON o.id=l.po_id WHERE o.business_id=? ORDER BY l.id`, [biz.id]);
  const byPo = new Map<number, PoLineView[]>();
  for (const l of lines) {
    const v: PoLineView = { id: l.id, itemId: l.item_id, name: l.name, unit: l.unit, ordered: l.qty_milli, received: Number(l.received), remaining: Math.max(0, l.qty_milli - Number(l.received)), unitCost: Number(l.unit_cost_tzs), value: orderLineValue(l.qty_milli, Number(l.unit_cost_tzs)) };
    (byPo.get(l.po_id) ?? byPo.set(l.po_id, []).get(l.po_id)!).push(v);
  }
  return pos.map(p => {
    const ls = byPo.get(p.id) ?? [], status = poStatus(ls.map(l => ({ ordered: l.ordered, received: l.received })), !!p.cancelled);
    const iv = inv.get(p.id), lineVal = (f: (l: { ordered: number; received: number; unitCost: number }) => number) => ls.reduce((a, l) => a + orderLineValue(f(l), l.unitCost), 0);
    return { locationId: p.location_id, locationName: p.lname ?? "Main store", revision: Number(p.revision), returnNote: p.return_note, receivedValue: lineVal(l => l.received), outstandingValue: lineVal(l => Math.max(0, l.ordered - l.received)), invoiceStatus: !iv ? "No deliveries yet" : Number(iv.w) > 0 ? `${iv.w} deliver${Number(iv.w) === 1 ? "y" : "ies"} awaiting invoice` : "Invoiced and matched", stage: p.stage, sent: !!p.sent_at, sentAt: p.sent_at ?? "", paymentTerms: p.payment_terms, createdBy: p.created_by, createdByName: p.cname ?? "", approvedByName: p.aname ?? "", shown: displayStatus(p.stage, status, !!p.sent_at), rejected: rej.get(p.id) ?? 0, id: p.id, number: p.number, supplierId: p.supplier_id, supplierName: p.name, orderDate: p.order_date, expectedDate: p.expected_date, note: p.note, status, value: ls.reduce((s, l) => s + l.value, 0), late: p.stage === "approved" && (status === "open" || status === "partial") && p.expected_date < today, lines: ls };
  });
}

// ---------- goods received ----------
/** qtyMilli = ACCEPTED quantity (enters stock). rejectedMilli = delivered but refused (recorded, never stocked). */
export type GrnLineInput = { poLineId?: number; itemId: number; qtyMilli: number; lineTotal: number; rejectedMilli?: number; rejectReason?: string };
export type GrnInput = {
  poId?: number; supplierId?: number; date: string; dueDate: string; reference?: string; extraCost?: number; extraCostNote?: string; lines: GrnLineInput[];
  vatTreatment: ItemVat; vatRate: number; amountIncludesVat: boolean; vatRegistered: boolean; userId?: number;
  /** Approve accepting MORE than the order. Only honoured when the signed-in user may approve purchases. */
  approveExcess?: boolean;
  /** Stock location that receives the goods. Defaults to the order's warehouse, else the main store. */
  locationId?: number | null;
};
/**
 * Receives stock, optionally against a purchase order. A supplier bill is always raised (goods are bought on credit here; pay it from Supplier bills).
 * extraCost (freight, clearing, handling) is spread across the lines by value and added to the stock cost and the same bill, with the same VAT treatment as the lines.
 */
export async function receiveGoods(input: GrnInput) {
  checkDate(input.date); checkDate(input.dueDate);
  if (input.dueDate < input.date) throw new Error("The bill due date cannot be before the receipt date.");
  if (!input.lines.length) throw new Error("Add at least one item received.");
  if (input.lines.some(l => (l.qtyMilli ?? 0) < 0 || (l.rejectedMilli ?? 0) < 0)) throw new Error("Quantities cannot be negative.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "receiving", "receive goods");
    if (!input.poId) await needRight(tx, input.userId, "direct_receipt", "receive goods without a purchase order");
    let excessOk = false;
    if (input.approveExcess) { try { await needRight(tx, input.userId, "receipt_approve", "approve extra stock"); excessOk = input.userId !== undefined; } catch { throw new Error("You are not allowed to approve extra stock. Ask someone who can approve receiving differences."); } }
    let supplierId = input.supplierId;
    const lineOf = new Map<number, { itemId: number; ordered: number; received: number; name: string }>();
    if (input.poId) {
      const po = (await tx.select<Array<{ supplier_id: number; cancelled: number; number: string; stage: Stage }>>("SELECT supplier_id,cancelled,number,stage FROM purchase_orders WHERE id=? AND business_id=?", [input.poId, biz.id]))[0];
      if (!po) throw new Error("Purchase order not found.");
      if (po.cancelled) throw new Error(`${po.number} is cancelled.`);
      if (po.stage !== "approved") throw new Error(`${po.number} has not been approved yet, so goods cannot be received against it.`);
      supplierId = po.supplier_id;
      const pl = await tx.select<Array<{ id: number; item_id: number; qty_milli: number; name: string; received: number }>>(
        `SELECT l.id,l.item_id,l.qty_milli,i.name,COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0) received
         FROM purchase_order_lines l JOIN items i ON i.id=l.item_id WHERE l.po_id=?`, [input.poId]);
      for (const l of pl) lineOf.set(l.id, { itemId: l.item_id, ordered: l.qty_milli, received: Number(l.received), name: l.name });
    }
    if (!supplierId) throw new Error("Choose the supplier.");
    const sup = (await tx.select<Array<{ kind: string; is_active: number }>>("SELECT kind,is_active FROM parties WHERE id=?", [supplierId]))[0];
    if (!sup || sup.kind !== "supplier" || !sup.is_active) throw new Error("Choose an active supplier.");
    const taken = new Map<number, number>(), excessLines: Array<{ poLineId: number; itemId: number; qty: number }> = [];
    for (const l of input.lines) {
      const rej = l.rejectedMilli ?? 0;
      if (l.poLineId !== undefined) {
        const pl = lineOf.get(l.poLineId);
        if (!pl || pl.itemId !== l.itemId) throw new Error("A line does not belong to this purchase order.");
        const already = pl.received + (taken.get(l.poLineId) ?? 0);
        const c = checkDelivery({ name: pl.name, ordered: pl.ordered, alreadyAccepted: already, accepted: l.qtyMilli, rejected: rej }, excessOk); if (c.problems.length) throw new Error(c.problems.join(" "));
        if (c.excess > 0) excessLines.push({ poLineId: l.poLineId, itemId: l.itemId, qty: c.excess });
        taken.set(l.poLineId, (taken.get(l.poLineId) ?? 0) + l.qtyMilli);
        if (rej > 0 && !(l.rejectReason ?? "").trim()) throw new Error(`${pl.name}: say why ${rej / 1000} was rejected.`);
      } else if (rej > 0) throw new Error("Rejected goods can only be recorded against a purchase order.");
      else if (l.qtyMilli <= 0) throw new Error("Enter the quantity received of every line.");
      if (l.qtyMilli > 0 && (!Number.isSafeInteger(l.lineTotal) || l.lineTotal <= 0)) throw new Error("Enter the cost of every line received, in whole TZS.");
    }
    const accepted = input.lines.filter(l => l.qtyMilli > 0), rejectedLines = input.lines.filter(l => (l.rejectedMilli ?? 0) > 0);
    if (!accepted.length) {
      // Nothing was accepted: only record what was refused. No stock, no bill, no ledger entry.
      if (!rejectedLines.length || !input.poId) throw new Error("Add at least one item received.");
      for (const l of rejectedLines) await tx.execute("INSERT INTO po_discrepancies(business_id,po_id,grn_id,po_line_id,item_id,kind,qty_milli,reason,created_by) VALUES(?,?,NULL,?,?,'rejected',?,?,?)", [biz.id, input.poId, l.poLineId ?? null, l.itemId, l.rejectedMilli, (l.rejectReason ?? "").trim(), input.userId ?? null]);
      await audit(tx, "UPDATE", "purchase_order", input.poId, { rejectedOnly: rejectedLines.map(l => ({ item: l.itemId, qty: l.rejectedMilli, reason: l.rejectReason })), by: input.userId ?? null });
      return { id: 0, number: "", stockReference: "", billNumber: "", net: 0 };
    }
    let placeId = input.locationId;
    if (placeId === undefined && input.poId) placeId = (await tx.select<Array<{ location_id: number | null }>>("SELECT location_id FROM purchase_orders WHERE id=?", [input.poId]))[0]?.location_id ?? null;
    const place = await placeTx(tx, biz.id, placeId);
    const totals = addLandedCost(accepted.map(l => l.lineTotal), input.extraCost ?? 0);
    const gm = (await tx.select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='grni_mode'", [biz.id]))[0]?.value === "on";
    const r = await receiveStockTx(tx, biz.id, { accrue: gm, date: input.date, supplierId, dueDate: input.dueDate, reference: input.reference ?? "", vatTreatment: input.vatTreatment, vatRate: input.vatRate, amountIncludesVat: input.amountIncludesVat, vatRegistered: input.vatRegistered,
      lines: accepted.map((l, i) => ({ itemId: l.itemId, qtyMilli: l.qtyMilli, lineTotal: totals[i] })) });
    const number = await nextNumber(tx, "goods_receipts", GRN_PREFIX);
    const ins = await tx.execute("INSERT INTO goods_receipts(business_id,number,po_id,event_id,supplier_id,receipt_date,bill_id,supplier_ref,extra_cost_tzs,extra_cost_note,created_by,grni,accrued_net_tzs,vat_treatment,vat_rate,includes_vat,location_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [biz.id, number, input.poId ?? null, r.eventId, supplierId, input.date, r.billId ?? null, (input.reference ?? "").trim(), input.extraCost ?? 0, (input.extraCostNote ?? "").trim(), input.userId ?? null, gm ? 1 : 0, gm ? r.net : 0, input.vatRegistered ? input.vatTreatment : "none", input.vatRate, input.amountIncludesVat ? 1 : 0, place]);
    const id = insertedId(ins, "goods received note");
    if (place) for (const l of accepted) await tx.execute("INSERT INTO stock_location_qty(location_id,item_id,qty_milli) VALUES(?,?,?) ON CONFLICT(location_id,item_id) DO UPDATE SET qty_milli=qty_milli+excluded.qty_milli", [place, l.itemId, l.qtyMilli]);
    for (const l of accepted) await tx.execute("INSERT INTO goods_receipt_lines(receipt_id,po_line_id,item_id,qty_milli,line_total_tzs) VALUES(?,?,?,?,?)", [id, l.poLineId ?? null, l.itemId, l.qtyMilli, l.lineTotal]);
    for (const l of rejectedLines) await tx.execute("INSERT INTO po_discrepancies(business_id,po_id,grn_id,po_line_id,item_id,kind,qty_milli,reason,created_by) VALUES(?,?,?,?,?,'rejected',?,?,?)", [biz.id, input.poId, id, l.poLineId ?? null, l.itemId, l.rejectedMilli, (l.rejectReason ?? "").trim(), input.userId ?? null]);
    for (const x of excessLines) await tx.execute("INSERT INTO po_discrepancies(business_id,po_id,grn_id,po_line_id,item_id,kind,qty_milli,reason,approved_by,created_by) VALUES(?,?,?,?,?,'excess',?,?,?,?)", [biz.id, input.poId, id, x.poLineId, x.itemId, x.qty, "Delivered more than ordered", input.userId ?? null, input.userId ?? null]);
    await audit(tx, "CREATE", "goods_receipt", id, { number, po: input.poId ?? null, stockEvent: r.reference, bill: r.billNumber, extraCost: input.extraCost ?? 0, rejected: rejectedLines.length, excessApproved: excessLines.length, by: input.userId ?? null });
    return { id, number, stockReference: r.reference, billNumber: r.billNumber ?? "", net: r.net, awaitingInvoice: gm };
  });
}

export type GrnView = { id: number; number: string; date: string; poNumber: string; supplierName: string; stockReference: string; billNumber: string; total: number; extraCost: number; reversed: boolean };
export async function listReceipts(limit = 200): Promise<GrnView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const rows = await d.select<Array<{ id: number; number: string; receipt_date: string; po_number: string | null; name: string; event_id: number; bill_number: string | null; total: number; extra: number; voided: number }>>(
    `SELECT r.id,r.number,r.receipt_date,o.number po_number,p.name,r.event_id,x.number bill_number,r.extra_cost_tzs extra,e.voided,
       COALESCE((SELECT SUM(g.line_total_tzs) FROM goods_receipt_lines g WHERE g.receipt_id=r.id),0)+r.extra_cost_tzs total
     FROM goods_receipts r JOIN parties p ON p.id=r.supplier_id JOIN stock_events e ON e.id=r.event_id LEFT JOIN purchase_orders o ON o.id=r.po_id LEFT JOIN documents x ON x.id=r.bill_id
     WHERE r.business_id=? ORDER BY r.id DESC LIMIT ?`, [biz.id, limit]);
  return rows.map(r => ({ id: r.id, number: r.number, date: r.receipt_date, poNumber: r.po_number ?? "", supplierName: r.name, stockReference: `STK-${String(r.event_id).padStart(6, "0")}`, billNumber: r.bill_number ?? "", total: Number(r.total), extraCost: Number(r.extra), reversed: !!r.voided }));
}

// ---------- supplier returns (debit notes) ----------
export type ReturnInput = { billId: number; date: string; reason: string; lines: Array<{ itemId: number; qtyMilli: number; credit: number }>; userId?: number };
/** Stock bills of a supplier that still have a balance, and what can be returned from each. */
export type ReturnableBill = { billId: number; number: string; date: string; supplierName: string; outstanding: number; vatTreatment: string; vatRate: number; includesVat: boolean; items: Array<{ itemId: number; name: string; unit: string; received: number; returned: number; available: number }> };
export async function listReturnableBills(): Promise<ReturnableBill[]> {
  const d = await db(), biz = await getActiveBusiness();
  const bills = (await getDocuments({ docType: "bill" })).filter(b => b.status === "open" && b.outstanding_tzs > 0);
  const out: ReturnableBill[] = [];
  for (const b of bills) {
    const ev = await d.select<Array<{ id: number }>>("SELECT e.id FROM stock_event_links l JOIN stock_events e ON e.id=l.event_id WHERE l.journal_entry_id=? AND e.kind='purchase' AND e.voided=0 AND e.business_id=?", [b.journal_entry_id, biz.id]);
    if (!ev.length) continue;
    const items = await d.select<Array<{ item_id: number; name: string; unit: string; received: number; returned: number }>>(
      `SELECT m.item_id,i.name,i.unit,SUM(m.qty_milli) received,
         COALESCE((SELECT SUM(l.qty_milli) FROM supplier_return_lines l JOIN supplier_returns r ON r.id=l.return_id JOIN stock_events e2 ON e2.id=r.event_id WHERE r.bill_id=? AND l.item_id=m.item_id AND e2.voided=0),0) returned
       FROM stock_moves m JOIN items i ON i.id=m.item_id WHERE m.event_id=? GROUP BY m.item_id`, [b.id, ev[0].id]);
    out.push({ billId: b.id, number: b.number, date: b.doc_date, supplierName: b.party_name, outstanding: b.outstanding_tzs, vatTreatment: b.vat_treatment, vatRate: b.vat_rate, includesVat: !!b.amount_includes_vat,
      items: items.map(i => ({ itemId: i.item_id, name: i.name, unit: i.unit, received: Number(i.received), returned: Number(i.returned), available: Number(i.received) - Number(i.returned) })).filter(i => i.available > 0) });
  }
  return out.filter(b => b.items.length);
}

/**
 * Returns stock to a supplier and credits the supplier's bill. `credit` per line is what the supplier agreed to credit for that line, typed the same
 * way as the bill (with VAT if the bill's amounts included VAT). The credit cannot be more than the bill still owes. To undo it, use Reverse on the Stock page.
 */
export async function createSupplierReturn(input: ReturnInput) {
  checkDate(input.date);
  if (!input.reason.trim()) throw new Error("A reason is required.");
  if (!input.lines.length) throw new Error("Choose at least one item to return.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    const bill = (await getDocuments({ id: input.billId }, tx))[0];
    if (!bill || bill.doc_type !== "bill") throw new Error("Supplier bill not found.");
    if (bill.status !== "open") throw new Error("Only an open supplier bill can be credited. If it is already paid, ask the supplier for a refund and record it as a normal receipt.");
    if (input.date < bill.doc_date) throw new Error(`The return date cannot be before the bill date (${bill.doc_date}).`);
    const ev = (await tx.select<Array<{ id: number }>>("SELECT e.id FROM stock_event_links l JOIN stock_events e ON e.id=l.event_id WHERE l.journal_entry_id=? AND e.kind='purchase' AND e.voided=0 AND e.business_id=?", [bill.journal_entry_id, biz.id]))[0];
    if (!ev) throw new Error("This bill did not come from received stock, so it cannot be credited here. Reverse or adjust it from Supplier bills.");
    const recd = new Map((await tx.select<Array<{ item_id: number; q: number }>>("SELECT item_id,SUM(qty_milli) q FROM stock_moves WHERE event_id=? GROUP BY item_id", [ev.id])).map(r => [r.item_id, Number(r.q)]));
    const ret = new Map((await tx.select<Array<{ item_id: number; q: number }>>("SELECT l.item_id,SUM(l.qty_milli) q FROM supplier_return_lines l JOIN supplier_returns r ON r.id=l.return_id JOIN stock_events e ON e.id=r.event_id WHERE r.bill_id=? AND e.voided=0 GROUP BY l.item_id", [bill.id])).map(r => [r.item_id, Number(r.q)]));
    const merged = new Map<number, { qty: number; credit: number }>();
    for (const l of input.lines) { const m = merged.get(l.itemId) ?? { qty: 0, credit: 0 }; m.qty += l.qtyMilli; m.credit += l.credit; merged.set(l.itemId, m); }
    const items = await getStockItems(tx, biz.id, [...merged.keys()]);
    for (const [id, m] of merged) {
      const it = needItem(items, id);
      const bad = checkReturnQty(it.name, recd.get(id) ?? 0, ret.get(id) ?? 0, m.qty); if (bad) throw new Error(bad);
      if (m.qty > it.qty_milli) throw new Error(`${it.name}: only ${fmtQty(it.qty_milli)} ${it.unit} is on hand (the rest was sold or adjusted), so that much cannot go back. Adjust the stock first or return less.`);
      if (!Number.isSafeInteger(m.credit) || m.credit <= 0) throw new Error(`Enter the credit the supplier gave for ${it.name}, in whole TZS.`);
    }
    const ids = [...merged.keys()], entered = [...merged.values()].reduce((s, m) => s + m.credit, 0);
    const split = creditSplit(entered, { treatment: bill.vat_treatment, rate: bill.vat_rate, includes: !!bill.amount_includes_vat });
    if (split.gross > bill.outstanding_tzs) throw new Error(`The credit (TZS ${split.gross.toLocaleString("en-US")}) is more than the bill still owes (TZS ${bill.outstanding_tzs.toLocaleString("en-US")}).`);
    const costs = ids.map(id => { const it = needItem(items, id); return issueValue(it.qty_milli, it.value_tzs, merged.get(id)!.qty); });
    const nets = allocate(split.net, ids.map(id => merged.get(id)!.credit));
    const cost = costs.reduce((s, c) => s + c, 0);
    const number = await nextNumber(tx, "supplier_returns", DN_PREFIX);
    const sev = await newStockEvent(tx, biz.id, "supplier_return", input.date, number, `${input.reason.trim()} · ${bill.number}`);
    const label = `Debit note ${number} · ${bill.number} · ${bill.party_name}`.slice(0, 190);
    const pay = await tx.execute("INSERT INTO doc_payments(token,document_id,pay_date,amount_tzs,account_code,reference) VALUES(?,?,?,?,?,?)", [(globalThis.crypto as Crypto).randomUUID(), bill.id, input.date, split.gross, "1200", number]);
    const payId = insertedId(pay, "debit note credit");
    const j = await insertJournal({ date: input.date, description: label, sourceType: "payment", sourceId: String(payId), lines: debitNoteLines({ gross: split.gross, vat: split.vat, net: split.net, cost, label }) }, tx);
    await tx.execute("UPDATE doc_payments SET journal_entry_id=? WHERE id=?", [j.id, payId]);
    await linkStockEvent(tx, sev.id, j.id);
    for (let k = 0; k < ids.length; k++) await applyMove(tx, sev.id, needItem(items, ids[k]), -merged.get(ids[k])!.qty, -costs[k]);
    const ins = await tx.execute("INSERT INTO supplier_returns(business_id,number,bill_id,supplier_id,event_id,payment_id,return_date,reason,net_tzs,vat_tzs,gross_tzs,cost_tzs,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [biz.id, number, bill.id, bill.party_id, sev.id, payId, input.date, input.reason.trim(), split.net, split.vat, split.gross, cost, input.userId ?? null]);
    const rid = insertedId(ins, "supplier return");
    for (let k = 0; k < ids.length; k++) await tx.execute("INSERT INTO supplier_return_lines(return_id,item_id,qty_milli,credit_tzs,cost_tzs) VALUES(?,?,?,?,?)", [rid, ids[k], merged.get(ids[k])!.qty, nets[k], costs[k]]);
    await auditStock(tx, "STOCK", sev.id, { kind: "supplier_return", number, bill: bill.number, gross: split.gross, cost });
    return { id: rid, number, gross: split.gross, vat: split.vat, stockReference: sev.ref, journalNumber: j.entryNumber };
  });
}

export type ReturnView = { id: number; number: string; date: string; billNumber: string; supplierName: string; reason: string; gross: number; cost: number; stockReference: string; reversed: boolean };
export async function listSupplierReturns(limit = 200): Promise<ReturnView[]> {
  const d = await db(), biz = await getActiveBusiness();
  const rows = await d.select<Array<{ id: number; number: string; return_date: string; bill: string; name: string; reason: string; gross_tzs: number; cost_tzs: number; event_id: number; voided: number }>>(
    `SELECT r.id,r.number,r.return_date,x.number bill,p.name,r.reason,r.gross_tzs,r.cost_tzs,r.event_id,e.voided FROM supplier_returns r JOIN documents x ON x.id=r.bill_id JOIN parties p ON p.id=r.supplier_id JOIN stock_events e ON e.id=r.event_id
     WHERE r.business_id=? ORDER BY r.id DESC LIMIT ?`, [biz.id, limit]);
  return rows.map(r => ({ id: r.id, number: r.number, date: r.return_date, billNumber: r.bill, supplierName: r.name, reason: r.reason, gross: Number(r.gross_tzs), cost: Number(r.cost_tzs), stockReference: `STK-${String(r.event_id).padStart(6, "0")}`, reversed: !!r.voided }));
}

// ---------- supplier statement ----------
export async function getSupplierStatement(supplierId: number, from: string, to: string): Promise<SupplierStatement> {
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw new Error("Choose a valid period.");
  const d = await db();
  const bills = await getDocuments({ docType: "bill", partyId: supplierId });
  const pays = await d.select<Array<{ document_id: number; pay_date: string; amount_tzs: number; account_code: string; reference: string }>>(
    `SELECT y.document_id,y.pay_date,y.amount_tzs,y.account_code,y.reference FROM doc_payments y JOIN documents x ON x.id=y.document_id JOIN journal_entries j ON j.id=y.journal_entry_id
     WHERE x.party_id=? AND x.doc_type='bill' AND j.status='posted' ORDER BY y.pay_date,y.id`, [supplierId]);
  return buildSupplierStatement(
    bills.map(b => ({ id: b.id, number: b.number, date: b.doc_date, due: b.due_date, total: b.total_tzs, description: b.description, void: b.status === "void" })),
    pays.map(p => ({ billId: p.document_id, date: p.pay_date, amount: p.amount_tzs, reference: p.reference, isDebitNote: p.account_code === "1200" })), from, to);
}

// ---------- integrity checks (shown on Financial reports) ----------
export async function purchasingChecks(): Promise<IntegrityCheck[]> {
  const d = await db(), out: IntegrityCheck[] = [];
  const over = await d.select<Array<{ number: string }>>(
    `SELECT DISTINCT o.number FROM purchase_order_lines l JOIN purchase_orders o ON o.id=l.po_id
     WHERE COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0)>l.qty_milli`);
  out.push({ name: "No purchase order line is received beyond its ordered quantity", ok: over.length === 0, detail: over.length ? `Check: ${over.slice(0, 5).map(o => o.number).join(", ")}` : "All order lines are within their ordered quantities." });
  const dn = await d.select<Array<{ number: string }>>(
    `SELECT r.number FROM supplier_returns r LEFT JOIN doc_payments y ON y.id=r.payment_id LEFT JOIN journal_entries j ON j.id=y.journal_entry_id JOIN stock_events e ON e.id=r.event_id
     WHERE e.voided=0 AND (y.id IS NULL OR y.amount_tzs<>r.gross_tzs OR j.id IS NULL OR j.status<>'posted')`);
  out.push({ name: "Every debit note agrees with its credit on the supplier bill", ok: dn.length === 0, detail: dn.length ? `Check: ${dn.slice(0, 5).map(o => o.number).join(", ")}. If a journal was reversed on the Journal entries page, use Reverse on the Stock page instead.` : "All debit notes match their posted credits." });
  const bal = Number((await d.select<Array<{ b: number }>>(`SELECT COALESCE(SUM(l.credit_tzs-l.debit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id JOIN journal_entries j ON j.id=l.journal_entry_id WHERE a.code='2050' AND j.status IN ('posted','reversed')`))[0]?.b ?? 0);
  const pend = Number((await d.select<Array<{ v: number }>>(`SELECT COALESCE(SUM(r.accrued_net_tzs),0) v FROM goods_receipts r JOIN stock_events e ON e.id=r.event_id LEFT JOIN documents x ON x.id=r.bill_id LEFT JOIN journal_entries jx ON jx.id=x.journal_entry_id WHERE r.grni=1 AND e.voided=0 AND (x.id IS NULL OR jx.status<>'posted')`))[0]?.v ?? 0);
  out.push({ name: "Goods received not invoiced (GRNI) equals the deliveries still awaiting an invoice", ok: bal === pend, detail: bal === pend ? `TZS ${pend.toLocaleString("en-US")} is awaiting supplier invoices.` : `The ledger holds TZS ${bal.toLocaleString("en-US")} but deliveries awaiting invoices total TZS ${pend.toLocaleString("en-US")}. Look for a journal posted to account 2050 by hand or reversed on the Journal entries page.` });
  return out;
}

// ---------- invoice verification (GRNI) ----------
export type Unverified = { id: number; number: string; date: string; supplierId: number; supplierName: string; poNumber: string; accruedNet: number; reference: string };
/** Deliveries received and accrued to GRNI that are still waiting for the supplier's invoice. */
export async function listUnverified(): Promise<Unverified[]> {
  const biz = await getActiveBusiness();
  const rows = await (await db()).select<Array<{ id: number; number: string; receipt_date: string; supplier_id: number; name: string; po: string | null; accrued_net_tzs: number; supplier_ref: string }>>(
    `SELECT r.id,r.number,r.receipt_date,r.supplier_id,p.name,o.number po,r.accrued_net_tzs,r.supplier_ref FROM goods_receipts r JOIN parties p ON p.id=r.supplier_id JOIN stock_events e ON e.id=r.event_id LEFT JOIN purchase_orders o ON o.id=r.po_id
      LEFT JOIN documents x ON x.id=r.bill_id LEFT JOIN journal_entries jx ON jx.id=x.journal_entry_id
     WHERE r.business_id=? AND r.grni=1 AND e.voided=0 AND (x.id IS NULL OR jx.status<>'posted') ORDER BY r.id`, [biz.id]);
  return rows.map(r => ({ id: r.id, number: r.number, date: r.receipt_date, supplierId: r.supplier_id, supplierName: r.name, poNumber: r.po ?? "", accruedNet: Number(r.accrued_net_tzs), reference: r.supplier_ref }));
}
export async function getVariancePct(): Promise<number> {
  const biz = await getActiveBusiness(), v = (await (await db()).select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='invoice_variance_pct'", [biz.id]))[0]?.value;
  return v === undefined ? 5 : Number(v);
}
/** An invoice whose net differs from the goods received by more than this percentage needs someone who may approve receiving differences. */
export async function setVariancePct(pct: number, userId?: number) {
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error("Enter a percentage from 0 to 100.");
  const biz = await getActiveBusiness(), d = await db();
  await d.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,'invoice_variance_pct',?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, String(pct)]);
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('UPDATE','invoice_variance_pct',?,?)", [String(biz.id), JSON.stringify({ pct, by: userId ?? null })]);
}
export type InvoiceInput = { approveVariance?: boolean; grnId: number; invoiceNo: string; invoiceDate: string; dueDate: string; amount: number; vatTreatment: ItemVat; vatRate: number; amountIncludesVat: boolean; userId?: number };
/**
 * The supplier's invoice arrives: post the bill (Dr GRNI for what was accrued, Dr/Cr Cost of Goods Sold for any price difference, Dr Input VAT, Cr Accounts Payable)
 * in ONE journal, so reversing the bill puts the delivery back to "awaiting invoice". Stock quantity and value are not touched.
 */
export async function verifyInvoice(input: InvoiceInput) {
  const biz = await getActiveBusiness();
  if (!input.invoiceNo.trim()) throw new Error("Enter the supplier's invoice number.");
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "verifybills", "verify supplier invoices");
    const g = (await tx.select<Array<{ id: number; number: string; supplier_id: number; event_id: number; grni: number; accrued_net_tzs: number; voided: number; bill_id: number | null; bstat: string | null }>>(
      `SELECT r.id,r.number,r.supplier_id,r.event_id,r.grni,r.accrued_net_tzs,e.voided,r.bill_id,jx.status bstat FROM goods_receipts r JOIN stock_events e ON e.id=r.event_id LEFT JOIN documents x ON x.id=r.bill_id LEFT JOIN journal_entries jx ON jx.id=x.journal_entry_id WHERE r.id=? AND r.business_id=?`, [input.grnId, biz.id]))[0];
    if (!g) throw new Error("Goods received note not found."); if (!g.grni) throw new Error(`${g.number} already has its supplier bill; it was received before invoice verification was switched on.`);
    if (g.voided) throw new Error(`${g.number} has been reversed.`); if (g.bill_id && g.bstat === "posted") throw new Error(`${g.number} already has a verified invoice.`);
    const treat = input.vatTreatment, std = treat === "standard", invNet = vatFromEntered(input.amount, std ? input.vatRate : 0, std ? input.amountIncludesVat : true).net, accrued = Number(g.accrued_net_tzs);
    const vlim = (await tx.select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='invoice_variance_pct'", [biz.id]))[0]?.value, pct = vlim === undefined ? 5 : Number(vlim);
    if (accrued > 0 && Math.abs(invNet - accrued) * 100 > pct * accrued) {
      if (!input.approveVariance) throw new Error(`The invoice (TZS ${invNet.toLocaleString("en-US")} before VAT) differs from the goods received (TZS ${accrued.toLocaleString("en-US")}) by more than ${pct}%. Someone who may approve receiving differences must approve it.`);
      try { await needRight(tx, input.userId, "receipt_approve", "approve price differences"); } catch { throw new Error("You are not allowed to approve a price difference. Ask someone who can approve receiving differences."); }
      if (input.userId === undefined) throw new Error("Sign in to approve a price difference.");
    }
    const doc = await createDocument({ docType: "bill", partyId: g.supplier_id, docDate: input.invoiceDate, dueDate: input.dueDate || input.invoiceDate, description: `Invoice ${input.invoiceNo.trim()} · ${g.number}`.slice(0, 190), amountTzs: input.amount, vatRate: input.vatRate, accountCode: "2050", vatTreatment: treat, amountIncludesVat: input.amountIncludesVat, accruedNet: Number(g.accrued_net_tzs) }, tx);
    const row = (await tx.select<Array<{ net_tzs: number; journal_entry_id: number }>>("SELECT net_tzs,journal_entry_id FROM documents WHERE id=?", [doc.id]))[0];
    await tx.execute("UPDATE goods_receipts SET bill_id=?,supplier_ref=?,invoice_ref=?,verified_by=?,verified_at=datetime('now','localtime') WHERE id=?", [doc.id, input.invoiceNo.trim(), input.invoiceNo.trim(), input.userId ?? null, g.id]);
    await tx.execute("INSERT OR IGNORE INTO stock_event_links(event_id,journal_entry_id) VALUES(?,?)", [g.event_id, row.journal_entry_id]); // reversing the delivery then reverses the bill too
    const variance = Number(row.net_tzs) - Number(g.accrued_net_tzs);
    await audit(tx, "UPDATE", "goods_receipt", g.id, { number: g.number, invoice: input.invoiceNo.trim(), bill: doc.number, accrued: g.accrued_net_tzs, invoiceNet: row.net_tzs, variance, by: input.userId ?? null });
    return { billNumber: doc.number, total: doc.total, variance, accruedNet: Number(g.accrued_net_tzs), invoiceNet: Number(row.net_tzs) };
  });
}

// ---------- on order, outstanding and matching ----------
/** Quantity ordered on approved, open orders and not yet accepted. This is NOT stock: it is shown beside available stock for planning. */
export async function getOnOrder(): Promise<Array<{ itemId: number; name: string; unit: string; onHand: number; onOrder: number; orders: string[] }>> {
  const pos = await listPurchaseOrders("9999-12-31"), m = new Map<number, { name: string; unit: string; onOrder: number; orders: string[] }>();
  for (const o of pos) if (o.stage === "approved" && (o.status === "open" || o.status === "partial"))
    for (const l of o.lines) if (l.remaining > 0) { const e = m.get(l.itemId) ?? { name: l.name, unit: l.unit, onOrder: 0, orders: [] }; e.onOrder += l.remaining; if (!e.orders.includes(o.number)) e.orders.push(o.number); m.set(l.itemId, e); }
  if (!m.size) return [];
  const d = await db(), biz = await getActiveBusiness(), hand = new Map((await d.select<Array<{ id: number; q: number }>>("SELECT id,qty_milli q FROM items WHERE business_id=?", [biz.id])).map(r => [Number(r.id), Number(r.q)]));
  return [...m.entries()].map(([itemId, e]) => ({ itemId, ...e, onHand: hand.get(itemId) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
}
export type PoMatch = { id: number; number: string; supplierName: string; status: string; lines: MatchRow[]; grns: string[]; bills: string[]; flagged: boolean };
/** Order against delivery against what was charged, for every order that has had a delivery or a rejection. */
export async function getPoMatching(): Promise<PoMatch[]> {
  const d = await db(), biz = await getActiveBusiness(), pos = (await listPurchaseOrders("9999-12-31")).filter(o => o.stage === "approved" || o.status === "received");
  const paidRows = await d.select<Array<{ po_line_id: number; total: number; t: string | null; rate: number | null; inc: number | null }>>(`SELECT g.po_line_id,g.line_total_tzs total,COALESCE(r.vat_treatment,x.vat_treatment) t,COALESCE(r.vat_rate,x.vat_rate) rate,COALESCE(r.includes_vat,x.amount_includes_vat) inc FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id LEFT JOIN documents x ON x.id=r.bill_id WHERE g.po_line_id IS NOT NULL AND e.voided=0 AND r.business_id=?`, [biz.id]);
  const paid: Array<{ po_line_id: number; v: number }> = []; // cost BEFORE VAT: orders are priced before VAT, so this is the like-for-like figure
  for (const r of paidRows) { const e = paid.find(x => x.po_line_id === Number(r.po_line_id)); const n = netOfEntered(Number(r.total), r.t, r.rate === null ? null : Number(r.rate), r.inc === null ? null : !!r.inc); if (e) e.v += n; else paid.push({ po_line_id: Number(r.po_line_id), v: n }); }
  const rej = await d.select<Array<{ po_line_id: number; q: number }>>("SELECT po_line_id,SUM(qty_milli) q FROM po_discrepancies WHERE kind='rejected' AND po_line_id IS NOT NULL AND business_id=? GROUP BY po_line_id", [biz.id]);
  const docs = await d.select<Array<{ po_id: number; grn: string; bill: string | null }>>("SELECT r.po_id,r.number grn,x.number bill FROM goods_receipts r JOIN stock_events e ON e.id=r.event_id LEFT JOIN documents x ON x.id=r.bill_id WHERE r.po_id IS NOT NULL AND e.voided=0 AND r.business_id=? ORDER BY r.id", [biz.id]);
  const pv = new Map(paid.map(r => [Number(r.po_line_id), Number(r.v)])), rv = new Map(rej.map(r => [Number(r.po_line_id), Number(r.q)]));
  const out: PoMatch[] = [];
  for (const o of pos) {
    const grns = docs.filter(x => Number(x.po_id) === o.id), rejected = o.lines.some(l => rv.has(l.id));
    if (!grns.length && !rejected) continue;
    const lines = o.lines.map(l => matchLine({ name: l.name, ordered: l.ordered, accepted: l.received, rejected: rv.get(l.id) ?? 0, orderedValue: l.value, receivedValue: pv.get(l.id) ?? 0, unitCostOrdered: l.unitCost }));
    out.push({ id: o.id, number: o.number, supplierName: o.supplierName, status: o.shown.label, lines, grns: [...new Set(grns.map(g => g.grn))], bills: [...new Set(grns.map(g => g.bill).filter((b): b is string => !!b))], flagged: lines.some(l => l.flags.length > 0) });
  }
  return out;
}
export async function listDiscrepancies(limit = 200) {
  const biz = await getActiveBusiness();
  return (await db()).select<Array<{ id: number; created_at: string; po: string; grn: string | null; item: string; kind: string; qty_milli: number; reason: string; by: string | null; approver: string | null }>>(
    `SELECT x.id,x.created_at,o.number po,g.number grn,i.name item,x.kind,x.qty_milli,x.reason,u.name by,a.name approver FROM po_discrepancies x JOIN purchase_orders o ON o.id=x.po_id JOIN items i ON i.id=x.item_id LEFT JOIN goods_receipts g ON g.id=x.grn_id LEFT JOIN users u ON u.id=x.created_by LEFT JOIN users a ON a.id=x.approved_by WHERE x.business_id=? ORDER BY x.id DESC LIMIT ?`, [biz.id, limit]);
}

// ---------- return, edit, amend ----------
/** The approver sends a pending order back to its preparer with a note. */
export async function returnPurchaseOrder(id: number, note: string, userId?: number) {
  if (!note.trim()) throw new Error("Say what needs to change.");
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "po_approve", "return purchase orders"); const po = await loadPo(tx, id, biz.id); if (po.stage !== "pending") throw new Error(`${po.number} is not waiting for approval.`);
    await tx.execute("UPDATE purchase_orders SET stage='draft',return_note=? WHERE id=?", [note.trim(), id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, stage: "returned", note: note.trim(), by: userId ?? null });
  });
}
export type PoEdit = { locationId?: number | null; expectedDate: string; paymentTerms?: string; note?: string; lines: PoLineInput[]; userId?: number };
/** A draft can be edited freely. Nothing has been ordered yet. */
export async function updateDraftPurchaseOrder(id: number, input: PoEdit) {
  checkDate(input.expectedDate); const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, input.userId, "purchasing", "edit purchase orders"); const po = await loadPo(tx, id, biz.id); if (po.stage !== "draft") throw new Error(`${po.number} is no longer a draft. Use Amend to change an approved order.`);
    await checkPoLines(tx, biz.id, input.lines);
    await tx.execute("UPDATE purchase_orders SET expected_date=?,payment_terms=?,note=?,return_note='',location_id=? WHERE id=?", [input.expectedDate, (input.paymentTerms ?? "").trim(), (input.note ?? "").trim(), await placeTx(tx, biz.id, input.locationId), id]);
    await tx.execute("DELETE FROM purchase_order_lines WHERE po_id=?", [id]);
    for (const l of input.lines) await tx.execute("INSERT INTO purchase_order_lines(po_id,item_id,qty_milli,unit_cost_tzs) VALUES(?,?,?,?)", [id, l.itemId, l.qtyMilli, l.unitCost]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, edited: true, lines: input.lines.length, by: input.userId ?? null });
  });
}
/**
 * An approved order is never edited silently. Amending keeps a revision (before and after, who, why). If approval is switched on and the new value is
 * above the limit the order goes back to Pending approval and must be sent again; goods already received stay received, and no line can go below them.
 */
export async function amendPurchaseOrder(id: number, input: { reason: string; expectedDate?: string; lines: PoLineInput[]; userId?: number }) {
  if (!input.reason.trim()) throw new Error("A reason for the change is required.");
  if (input.expectedDate) checkDate(input.expectedDate);
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "purchasing", "amend purchase orders"); const po = await loadPo(tx, id, biz.id);
    if (po.stage !== "approved") throw new Error(`${po.number} is ${po.stage === "pending" ? "waiting for approval" : "still a draft"}. Edit it as a draft instead.`);
    await checkPoLines(tx, biz.id, input.lines);
    const old = await tx.select<Array<{ id: number; item_id: number; qty_milli: number; unit_cost_tzs: number; got: number }>>(
      `SELECT l.id,l.item_id,l.qty_milli,l.unit_cost_tzs,COALESCE((SELECT SUM(g.qty_milli) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id=g.receipt_id JOIN stock_events e ON e.id=r.event_id WHERE g.po_line_id=l.id AND e.voided=0),0) got FROM purchase_order_lines l WHERE l.po_id=?`, [id]);
    const names = new Map((await tx.select<Array<{ id: number; name: string }>>("SELECT id,name FROM items WHERE business_id=?", [biz.id])).map(r => [Number(r.id), r.name]));
    for (const o of old) {
      const n = input.lines.find(l => l.itemId === Number(o.item_id));
      if (!n && Number(o.got) > 0) throw new Error(`${names.get(Number(o.item_id))} has already been received and cannot be removed.`);
      if (n && n.qtyMilli < Number(o.got)) throw new Error(`${names.get(Number(o.item_id))}: ${Number(o.got) / 1000} has already been received, so the order cannot be below that.`);
    }
    const snap = (ls: Array<{ itemId: number; qtyMilli: number; unitCost: number }>) => JSON.stringify(ls.map(l => ({ item: names.get(l.itemId) ?? String(l.itemId), qty: l.qtyMilli / 1000, cost: l.unitCost })));
    const before = old.map(o => ({ itemId: Number(o.item_id), qtyMilli: Number(o.qty_milli), unitCost: Number(o.unit_cost_tzs) })), same = JSON.stringify(before.sort((a, b) => a.itemId - b.itemId)) === JSON.stringify([...input.lines].sort((a, b) => a.itemId - b.itemId).map(l => ({ itemId: l.itemId, qtyMilli: l.qtyMilli, unitCost: l.unitCost })));
    if (same && !input.expectedDate) throw new Error("Nothing was changed.");
    const limit = await approvalLimitTx(tx, biz.id), value = input.lines.reduce((a, l) => a + orderLineValue(l.qtyMilli, l.unitCost), 0), reapproval = approvalNeeded(value, limit);
    // update in place so goods-received links to line ids survive; add and remove the rest
    for (const o of old) { const n = input.lines.find(l => l.itemId === Number(o.item_id)); if (n) await tx.execute("UPDATE purchase_order_lines SET qty_milli=?,unit_cost_tzs=? WHERE id=?", [n.qtyMilli, n.unitCost, o.id]); else await tx.execute("DELETE FROM purchase_order_lines WHERE id=?", [o.id]); }
    for (const l of input.lines) if (!old.some(o => Number(o.item_id) === l.itemId)) await tx.execute("INSERT INTO purchase_order_lines(po_id,item_id,qty_milli,unit_cost_tzs) VALUES(?,?,?,?)", [id, l.itemId, l.qtyMilli, l.unitCost]);
    const rev = Number((await tx.select<Array<{ r: number }>>("SELECT revision r FROM purchase_orders WHERE id=?", [id]))[0].r) + 1;
    await tx.execute("INSERT INTO po_revisions(po_id,rev_no,before_json,after_json,reason,reapproval,created_by) VALUES(?,?,?,?,?,?,?)", [id, rev, snap(before), snap(input.lines), input.reason.trim(), reapproval ? 1 : 0, input.userId ?? null]);
    await tx.execute(`UPDATE purchase_orders SET revision=?,expected_date=COALESCE(?,expected_date),sent_at=NULL,sent_by=NULL${reapproval ? ",stage='pending',submitted_by=?,approved_by=NULL,approved_at=NULL" : ""} WHERE id=?`, reapproval ? [rev, input.expectedDate ?? null, input.userId ?? null, id] : [rev, input.expectedDate ?? null, id]);
    await audit(tx, "UPDATE", "purchase_order", id, { number: po.number, amended: true, revision: rev, reason: input.reason.trim(), value, reapproval, by: input.userId ?? null });
    return { revision: rev, reapproval };
  });
}

// ---------- purchase requisitions ----------
export type Requisition = { id: number; number: string; requesterId: number | null; requester: string; itemId: number; item: string; unit: string; qtyMilli: number; onHand: number; reason: string; requiredDate: string; status: string; poNumber: string; reviewNote: string; createdAt: string };
const PR_PREFIX = "PR-";
/** Anyone with the request right can say what is needed and why. Nothing is ordered and nothing is approved here. */
export async function createRequisition(input: { itemId: number; qtyMilli: number; reason: string; requiredDate: string; userId?: number }) {
  checkDate(input.requiredDate); if (!input.reason.trim()) throw new Error("Say why this is needed.");
  if (!Number.isSafeInteger(input.qtyMilli) || input.qtyMilli <= 0) throw new Error("Enter the quantity needed.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "requisition", "raise purchase requests");
    const it = (await tx.select<Array<{ name: string; kind: string; is_active: number }>>("SELECT name,kind,is_active FROM items WHERE id=? AND business_id=?", [input.itemId, biz.id]))[0];
    if (!it || it.kind !== "stock" || !it.is_active) throw new Error("Choose an active stock item.");
    const today = String((await tx.select<Array<{ t: string }>>("SELECT date('now','localtime') t"))[0].t); if (input.requiredDate < today) throw new Error("The required date cannot be in the past.");
    const number = await nextNumber(tx, "purchase_requisitions", PR_PREFIX);
    const ins = await tx.execute("INSERT INTO purchase_requisitions(business_id,number,requester_id,item_id,qty_milli,reason,required_date) VALUES(?,?,?,?,?,?,?)", [biz.id, number, input.userId ?? null, input.itemId, input.qtyMilli, input.reason.trim(), input.requiredDate]);
    const id = insertedId(ins, "purchase request"); await audit(tx, "CREATE", "purchase_requisition", id, { number, item: it.name, qty: input.qtyMilli / 1000, by: input.userId ?? null });
    return { id, number };
  });
}
/** Requesters see their own requests; anyone who prepares purchase orders sees all of them. */
export async function listRequisitions(userId?: number): Promise<Requisition[]> {
  const d = await db(), biz = await getActiveBusiness(); let own: number | null = null;
  if (userId !== undefined) { const u = (await d.select<Array<{ role: string; perms: string }>>("SELECT role,perms FROM users WHERE id=?", [userId]))[0]; if (u && !hasPerm({ role: u.role as never, perms: parsePerms(u.perms) }, "purchasing") && u.role !== "accountant" && !u.perms.includes("@accountant")) own = userId; }
  const rows = await d.select<Array<{ id: number; number: string; requester_id: number | null; rn: string | null; item_id: number; name: string; unit: string; qty_milli: number; onhand: number; reason: string; required_date: string; status: string; po: string | null; review_note: string; created_at: string }>>(
    `SELECT q.id,q.number,q.requester_id,u.name rn,q.item_id,i.name,i.unit,q.qty_milli,i.qty_milli onhand,q.reason,q.required_date,q.status,o.number po,q.review_note,q.created_at FROM purchase_requisitions q JOIN items i ON i.id=q.item_id LEFT JOIN users u ON u.id=q.requester_id LEFT JOIN purchase_orders o ON o.id=q.po_id
      WHERE q.business_id=? ${own !== null ? "AND q.requester_id=" + Number(own) : ""} ORDER BY q.id DESC LIMIT 300`, [biz.id]);
  return rows.map(r => ({ id: r.id, number: r.number, requesterId: r.requester_id, requester: r.rn ?? "", itemId: r.item_id, item: r.name, unit: r.unit, qtyMilli: Number(r.qty_milli), onHand: Number(r.onhand), reason: r.reason, requiredDate: r.required_date, status: r.status, poNumber: r.po ?? "", reviewNote: r.review_note, createdAt: r.created_at }));
}
async function loadPr(tx: Conn, id: number, bizId: number) {
  const q = (await tx.select<Array<{ number: string; status: string; requester_id: number | null }>>("SELECT number,status,requester_id FROM purchase_requisitions WHERE id=? AND business_id=?", [id, bizId]))[0];
  if (!q) throw new Error("Purchase request not found."); if (q.status !== "open") throw new Error(`${q.number} is already ${q.status}.`); return q;
}
export async function cancelRequisition(id: number, userId?: number) {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const q = await loadPr(tx, id, biz.id);
    if (userId !== undefined && q.requester_id !== userId) await needRight(tx, userId, "purchasing", "cancel someone else's request"); else await needRight(tx, userId, "requisition", "cancel requests");
    await tx.execute("UPDATE purchase_requisitions SET status='cancelled' WHERE id=?", [id]); await audit(tx, "UPDATE", "purchase_requisition", id, { number: q.number, status: "cancelled", by: userId ?? null });
  });
}
export async function rejectRequisition(id: number, note: string, userId?: number) {
  if (!note.trim()) throw new Error("Give the requester a reason.");
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "purchasing", "review purchase requests"); const q = await loadPr(tx, id, biz.id);
    await tx.execute("UPDATE purchase_requisitions SET status='rejected',reviewed_by=?,review_note=? WHERE id=?", [userId ?? null, note.trim(), id]); await audit(tx, "UPDATE", "purchase_requisition", id, { number: q.number, status: "rejected", note: note.trim(), by: userId ?? null });
  });
}
/** The store manager turns open requests into ONE draft purchase order (same item on several requests is combined). The order still needs approval if the limit says so. */
export async function convertRequisitions(input: { ids: number[]; supplierId: number; unitCosts: Record<number, number>; orderDate: string; expectedDate: string; paymentTerms?: string; note?: string; userId?: number }) {
  checkDate(input.orderDate); checkDate(input.expectedDate); if (!input.ids.length) throw new Error("Choose at least one request.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "purchasing", "create purchase orders");
    const qty = new Map<number, number>();
    for (const id of input.ids) {
      await loadPr(tx, id, biz.id); const r = (await tx.select<Array<{ item_id: number; qty_milli: number }>>("SELECT item_id,qty_milli FROM purchase_requisitions WHERE id=?", [id]))[0];
      qty.set(Number(r.item_id), (qty.get(Number(r.item_id)) ?? 0) + Number(r.qty_milli));
    }
    const lines = [...qty.entries()].map(([itemId, q]) => { const c = input.unitCosts[itemId]; if (c === undefined) throw new Error("Enter the expected cost of every item."); return { itemId, qtyMilli: q, unitCost: c }; });
    const po = await createPoTx(tx, biz, { supplierId: input.supplierId, orderDate: input.orderDate, expectedDate: input.expectedDate, paymentTerms: input.paymentTerms, note: input.note || `From ${input.ids.length} purchase request${input.ids.length === 1 ? "" : "s"}`, lines, userId: input.userId });
    for (const id of input.ids) await tx.execute("UPDATE purchase_requisitions SET status='converted',po_id=?,reviewed_by=? WHERE id=?", [po.id, input.userId ?? null, id]);
    await audit(tx, "UPDATE", "purchase_order", po.id, { number: po.number, fromRequests: input.ids, by: input.userId ?? null });
    return po;
  });
}

// ---------- audit trail of one order ----------
export type TrailRow = { at: string; who: string; text: string };
export async function getPoTrail(poId: number): Promise<TrailRow[]> {
  const d = await db(), biz = await getActiveBusiness();
  const users = new Map((await d.select<Array<{ id: number; name: string }>>("SELECT id,name FROM users")).map(u => [Number(u.id), u.name]));
  const grns = (await d.select<Array<{ id: number }>>("SELECT id FROM goods_receipts WHERE po_id=? AND business_id=?", [poId, biz.id])).map(r => String(r.id));
  const prs = (await d.select<Array<{ id: number }>>("SELECT id FROM purchase_requisitions WHERE po_id=?", [poId])).map(r => String(r.id));
  const rows = await d.select<Array<{ at: string; entity_type: string; entity_id: string; details: string }>>("SELECT datetime(created_at,'localtime') at,entity_type,entity_id,details FROM audit_log WHERE (entity_type='purchase_order' AND entity_id=?) OR entity_type IN ('goods_receipt','purchase_requisition') ORDER BY id", [String(poId)]);
  const out: TrailRow[] = [];
  for (const r of rows) {
    if (r.entity_type === "goods_receipt" && !grns.includes(r.entity_id)) continue; if (r.entity_type === "purchase_requisition" && !prs.includes(r.entity_id)) continue;
    const o = (() => { try { return JSON.parse(r.details) as Record<string, unknown>; } catch { return {}; } })(), by = typeof o.by === "number" ? users.get(o.by) ?? `User ${o.by}` : "";
    const what = r.entity_type === "goods_receipt" ? (o.invoice ? `Invoice ${o.invoice} matched to ${o.number}${o.variance ? ` (price difference TZS ${Number(o.variance).toLocaleString("en-US")})` : ""}` : `Goods received ${o.number ?? ""}${o.rejected ? `, ${o.rejected} line(s) with rejected goods` : ""}${o.excessApproved ? `, extra stock approved` : ""}`)
      : r.entity_type === "purchase_requisition" ? `Purchase request ${o.number ?? ""} ${o.status ?? "raised"}${o.note ? `: ${o.note}` : ""}`
      : o.amended ? `Amended to revision ${o.revision}: ${o.reason}${o.reapproval ? " (sent for approval again)" : ""}` : o.edited ? "Draft edited" : o.sent ? "Sent to the supplier" : o.stage === "returned" ? `Returned for changes: ${o.note}` : o.stage === "rejected" ? `Rejected: ${o.reason}` : o.stage ? `Status: ${o.stage}` : o.cancelled || o.reason ? `Cancelled: ${o.reason ?? ""}` : o.fromRequests ? "Created from purchase requests" : o.rejectedOnly ? "Rejected goods recorded" : "Order created";
    out.push({ at: r.at, who: by, text: what });
  }
  const pays = await d.select<Array<{ at: string; amt: number; ref: string; acc: string; bill: string }>>(
    `SELECT y.pay_date||' '||'00:00' at,y.amount_tzs amt,y.reference ref,y.account_code acc,x.number bill FROM doc_payments y JOIN documents x ON x.id=y.document_id JOIN journal_entries j ON j.id=y.journal_entry_id
      WHERE j.status='posted' AND y.account_code<>'1200' AND x.id IN (SELECT bill_id FROM goods_receipts WHERE po_id=? AND business_id=? AND bill_id IS NOT NULL)`, [poId, biz.id]);
  for (const p of pays) out.push({ at: p.at, who: "", text: `Paid ${p.bill}: TZS ${Number(p.amt).toLocaleString("en-US")}${p.ref ? ` (ref ${p.ref})` : ""}` });
  out.sort((a, b) => a.at.localeCompare(b.at));
  return out;
}
