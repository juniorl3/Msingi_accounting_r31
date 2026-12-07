// Batch register storage. Recording or voiding a batch never changes stock quantities or the ledger. Writing off expired stock uses the ordinary stock adjustment.
import { db } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { adjustStock, listItems } from "./itemsDb.ts";
import { allocate, checkBatch, expiryReport } from "./batchRules.ts";
import type { Batch, ExpiryRow } from "./batchRules.ts";

export const DEFAULT_WARN_DAYS = 30;
export async function initialiseBatches() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_batches(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,item_id INTEGER NOT NULL REFERENCES items(id),batch_no TEXT NOT NULL,expiry_date TEXT,received_milli INTEGER NOT NULL CHECK(received_milli>0),received_on TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',is_void INTEGER NOT NULL DEFAULT 0,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_batch_no ON stock_batches(business_id,item_id,batch_no COLLATE NOCASE) WHERE is_void=0");
}
export async function getWarnDays(): Promise<number> {
  const biz = await getActiveBusiness(), r = await (await db()).select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key='expiry_warn_days'", [biz.id]);
  const n = Number(r[0]?.value); return Number.isInteger(n) && n >= 1 && n <= 365 ? n : DEFAULT_WARN_DAYS;
}
export async function setWarnDays(n: number): Promise<void> {
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error("Warn days must be a whole number from 1 to 365.");
  const biz = await getActiveBusiness();
  await (await db()).execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,'expiry_warn_days',?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, String(n)]);
}
export async function addBatch(input: { itemId: number; batchNo: string; expiry: string | null; receivedMilli: number; receivedOn: string; note?: string }, userId?: number): Promise<number> {
  const biz = await getActiveBusiness(), d = await db();
  const problems = checkBatch({ ...input, expiry: input.expiry || null }); if (problems.length) throw new Error(problems.join(" "));
  const it = (await d.select<Array<{ kind: string; name: string }>>("SELECT kind,name FROM items WHERE id=? AND business_id=?", [input.itemId, biz.id]))[0];
  if (!it || it.kind !== "stock") throw new Error("Choose a stock item.");
  if ((await d.select<Array<{ id: number }>>("SELECT id FROM stock_batches WHERE business_id=? AND item_id=? AND batch_no=? COLLATE NOCASE AND is_void=0", [biz.id, input.itemId, input.batchNo.trim()])).length) throw new Error(`Batch ${input.batchNo.trim()} is already recorded for ${it.name}.`);
  const r = await d.execute("INSERT INTO stock_batches(business_id,item_id,batch_no,expiry_date,received_milli,received_on,note,created_by) VALUES(?,?,?,?,?,?,?,?)", [biz.id, input.itemId, input.batchNo.trim(), input.expiry || null, input.receivedMilli, input.receivedOn, input.note?.trim() ?? "", userId ?? null]);
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('BATCH','stock_batch',?,?)", [String(r.lastInsertId), JSON.stringify({ item: it.name, batchNo: input.batchNo.trim(), expiry: input.expiry || null, qtyMilli: input.receivedMilli, by: userId ?? null })]);
  return Number(r.lastInsertId);
}
export async function voidBatch(id: number, userId?: number): Promise<void> {
  const biz = await getActiveBusiness();
  if (!(await (await db()).execute("UPDATE stock_batches SET is_void=1 WHERE id=? AND business_id=? AND is_void=0", [id, biz.id])).rowsAffected) throw new Error("Batch not found.");
  await (await db()).execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('BATCH','stock_batch',?,?)", [String(id), JSON.stringify({ action: "voided", by: userId ?? null })]);
}
export async function loadBatches(): Promise<Batch[]> {
  const biz = await getActiveBusiness();
  return (await (await db()).select<Array<{ id: number; item_id: number; batch_no: string; expiry_date: string | null; received_milli: number; received_on: string }>>("SELECT id,item_id,batch_no,expiry_date,received_milli,received_on FROM stock_batches WHERE business_id=? AND is_void=0", [biz.id]))
    .map(r => ({ id: r.id, itemId: r.item_id, batchNo: r.batch_no, expiry: r.expiry_date, receivedMilli: r.received_milli, receivedOn: r.received_on }));
}
export async function getExpiryReport(today: string) {
  const items = (await listItems(true)).filter(i => i.kind === "stock").map(i => ({ itemId: i.id, name: i.name, unit: i.unit, qtyMilli: i.qty_milli, unitCost: i.qty_milli > 0 ? Math.round(i.value_tzs / (i.qty_milli / 1000)) : 0 }));
  const warn = await getWarnDays();
  return { warnDays: warn, ...expiryReport(items, await loadBatches(), today, warn) };
}
/** Takes the expired stock of one batch out of the books as an ordinary "Damaged or expired" adjustment. A person presses the button; nothing does it automatically. */
export async function writeOffExpired(batch: ExpiryRow, date: string): Promise<{ reference: string; value: number }> {
  if (batch.status !== "expired") throw new Error("Only expired batches can be written off.");
  const cur = (await listItems(true)).find(i => i.id === batch.itemId); if (!cur) throw new Error("Item not found.");
  const mine = (await loadBatches()).filter(b => b.itemId === batch.itemId), now = allocate(cur.qty_milli, mine).left.find(b => b.id === batch.id);
  if (!now || now.leftMilli <= 0) throw new Error("There is nothing left in this batch to write off.");
  const r = await adjustStock({ date, itemId: batch.itemId, qtyMilli: -now.leftMilli, reason: "damage", note: `Expired batch ${batch.batchNo}` });
  return { reference: r.reference, value: r.value };
}
