// Stock-taking storage. Counting itself never changes stock or the ledger. Finishing a count posts ONE ordinary stock adjustment per differing item
// through adjustStock (reason "Stock-take difference"), so the accounting is exactly the same deterministic path as a manual adjustment.
import { db } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { adjustStock, listItems } from "./itemsDb.ts";
import { adjustmentPlan, summarise, varianceMilli, varianceValue } from "./countRules.ts";
import type { CountLine, CountSummary } from "./countRules.ts";
import { initialiseLocations } from "./locationDb.ts";

export type CountHead = { id: number; counted_on: string; note: string; status: "open" | "finalised" | "cancelled"; blind: number; created_by: number | null; finalised_at: string | null; category: string; /** The stock location this count covers; null = all stock together. */ location_id: number | null; location_name: string | null };
export type CountDetail = { head: CountHead; lines: CountLine[]; summary: CountSummary; postedLoss: number; postedGain: number };

export async function initialiseStocktake() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_counts(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,counted_on TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '',blind INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','finalised','cancelled')),created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,finalised_by INTEGER,finalised_at TEXT)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_count_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,count_id INTEGER NOT NULL REFERENCES stock_counts(id),item_id INTEGER NOT NULL REFERENCES items(id),unit_cost INTEGER NOT NULL DEFAULT 0,counted_milli INTEGER,adjusted_event_id INTEGER,posted_qty_milli INTEGER NOT NULL DEFAULT 0,posted_value INTEGER NOT NULL DEFAULT 0,UNIQUE(count_id,item_id))`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_count_lines ON stock_count_lines(count_id)");
  await initialiseLocations(); // the count list reads location names
  if (!(await d.select<Array<{ name: string }>>("PRAGMA table_info(stock_counts)")).some(c => c.name === "location_id")) await d.execute("ALTER TABLE stock_counts ADD COLUMN location_id INTEGER"); // r31: NULL = all stock together
}
/** What each item holds in one location right now: non-main locations have their own rows; the main store is the total minus the others. */
async function quantitiesAt(locationId: number): Promise<Map<number, number>> {
  const d = await db(), loc = (await d.select<Array<{ is_main: number }>>("SELECT is_main FROM stock_locations WHERE id=?", [locationId]))[0];
  if (!loc) throw new Error("That stock location no longer exists.");
  const m = new Map<number, number>();
  if (!loc.is_main) { for (const r of await d.select<Array<{ item_id: number; q: number }>>("SELECT item_id,qty_milli q FROM stock_location_qty WHERE location_id=?", [locationId])) m.set(r.item_id, Number(r.q)); return m; }
  const others = new Map<number, number>(); for (const r of await d.select<Array<{ item_id: number; s: number }>>("SELECT item_id,SUM(qty_milli) s FROM stock_location_qty GROUP BY item_id")) others.set(r.item_id, Number(r.s));
  for (const i of await d.select<Array<{ id: number; qty_milli: number }>>("SELECT id,qty_milli FROM items WHERE kind='stock'")) m.set(i.id, Number(i.qty_milli) - (others.get(i.id) ?? 0));
  return m;
}

export async function startCount(input: { date: string; note?: string; category?: string; blind?: boolean; locationId?: number | null }, userId?: number): Promise<number> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Enter a valid date.");
  const biz = await getActiveBusiness(), d = await db();
  const items = (await listItems(true)).filter(i => i.kind === "stock" && i.is_active && (!input.category || i.category === input.category));
  if (!items.length) throw new Error("There are no stock items to count.");
  if (input.locationId) await quantitiesAt(input.locationId); // refuses a location that does not exist
  const open = await d.select<Array<{ id: number }>>("SELECT id FROM stock_counts WHERE business_id=? AND status='open' AND category=? AND COALESCE(location_id,0)=COALESCE(?,0)", [biz.id, input.category ?? "", input.locationId ?? null]);
  if (open.length) throw new Error("A count for this selection is already open. Finish or cancel it first.");
  const r = await d.execute("INSERT INTO stock_counts(business_id,counted_on,note,category,blind,created_by,location_id) VALUES(?,?,?,?,?,?,?)", [biz.id, input.date, input.note?.trim() ?? "", input.category ?? "", input.blind ? 1 : 0, userId ?? null, input.locationId ?? null]);
  const id = Number(r.lastInsertId);
  for (const i of items) {
    let cost = i.qty_milli > 0 ? Math.round(i.value_tzs / (i.qty_milli / 1000)) : 0;
    if (cost === 0) { const last = await d.select<Array<{ q: number; v: number }>>("SELECT qty_milli q,value_tzs v FROM stock_moves WHERE item_id=? AND qty_milli>0 AND value_tzs>0 ORDER BY id DESC LIMIT 1", [i.id]); if (last[0]) cost = Math.round(last[0].v / (last[0].q / 1000)); }
    await d.execute("INSERT INTO stock_count_lines(count_id,item_id,unit_cost) VALUES(?,?,?)", [id, i.id, cost]);
  }
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('STOCKTAKE','stock_count',?,?)", [String(id), JSON.stringify({ action: "started", items: items.length, by: userId ?? null })]);
  return id;
}

export async function listCounts(): Promise<Array<CountHead & { items: number; counted: number }>> {
  const biz = await getActiveBusiness();
  return (await db()).select(`SELECT c.id,c.counted_on,c.note,c.status,c.blind,c.created_by,c.finalised_at,c.category,c.location_id,(SELECT name FROM stock_locations WHERE id=c.location_id) location_name,(SELECT COUNT(*) FROM stock_count_lines l WHERE l.count_id=c.id) items,(SELECT COUNT(*) FROM stock_count_lines l WHERE l.count_id=c.id AND l.counted_milli IS NOT NULL) counted FROM stock_counts c WHERE c.business_id=? ORDER BY c.id DESC`, [biz.id]);
}

/** Lines with the system quantity as it is RIGHT NOW (sales during the count are taken into account), or as it was at finishing for a finished count. */
export async function getCount(id: number): Promise<CountDetail> {
  const d = await db(), biz = await getActiveBusiness();
  const head = (await d.select<CountHead[]>("SELECT id,counted_on,note,status,blind,created_by,finalised_at,category,location_id,(SELECT name FROM stock_locations WHERE id=stock_counts.location_id) location_name FROM stock_counts WHERE id=? AND business_id=?", [id, biz.id]))[0];
  if (!head) throw new Error("Count not found.");
  const rows = await d.select<Array<{ id: number; item_id: number; name: string; category: string; unit: string; qty_milli: number; unit_cost: number; counted_milli: number | null; adjusted_event_id: number | null; posted_qty_milli: number; posted_value: number }>>(
    `SELECT l.id,l.item_id,i.name,i.category,i.unit,i.qty_milli,l.unit_cost,l.counted_milli,l.adjusted_event_id,l.posted_qty_milli,l.posted_value FROM stock_count_lines l JOIN items i ON i.id=l.item_id WHERE l.count_id=? ORDER BY i.category,i.name`, [id]);
  const done = head.status === "finalised", at = head.location_id && !done ? await quantitiesAt(head.location_id) : null;
  const lines: CountLine[] = rows.map(r => ({ lineId: r.id, itemId: r.item_id, name: r.name, category: r.category, unit: r.unit, unitCost: r.unit_cost, countedMilli: r.counted_milli, adjustedEventId: r.adjusted_event_id,
    // after finishing, the system figure is what the books said when the difference was posted: counted - posted difference
    systemMilli: done && r.counted_milli !== null ? r.counted_milli - r.posted_qty_milli : at ? (at.get(r.item_id) ?? 0) : r.qty_milli }));
  const gain = rows.filter(r => r.posted_value > 0).reduce((s, r) => s + r.posted_value, 0), loss = -rows.filter(r => r.posted_value < 0).reduce((s, r) => s + r.posted_value, 0);
  return { head, lines, summary: summarise(lines), postedGain: gain, postedLoss: loss };
}

export async function saveCounts(id: number, counts: Array<{ lineId: number; countedMilli: number | null }>): Promise<void> {
  const d = await db(), biz = await getActiveBusiness();
  const h = (await d.select<Array<{ status: string }>>("SELECT status FROM stock_counts WHERE id=? AND business_id=?", [id, biz.id]))[0];
  if (!h) throw new Error("Count not found."); if (h.status !== "open") throw new Error("This count is closed and can no longer be changed.");
  for (const c of counts) {
    if (c.countedMilli !== null && (!Number.isSafeInteger(c.countedMilli) || c.countedMilli < 0)) throw new Error("A counted quantity must be 0 or more.");
    await d.execute("UPDATE stock_count_lines SET counted_milli=? WHERE id=? AND count_id=?", [c.countedMilli, c.lineId, id]);
  }
}

/** Posts the differences. Safe to run again after a failure: items already adjusted are skipped. Returns what was posted and what could not be. */
export async function finaliseCount(id: number, date: string, userId?: number): Promise<{ posted: number; skipped: string[]; value: number }> {
  const d = await db(), biz = await getActiveBusiness(), cur = await getCount(id);
  if (cur.head.status !== "open") throw new Error("This count is already closed.");
  let posted = 0, value = 0;
  // Recovery: an earlier run may have posted an adjustment and stopped before recording it. Adopt it (never post twice); the books already match the count for that item.
  for (const l of cur.lines) {
    if (l.adjustedEventId !== null || l.countedMilli === null) continue;
    const prior = (await d.select<Array<{ id: number; q: number; v: number }>>("SELECT e.id,m.qty_milli q,m.value_tzs v FROM stock_events e JOIN stock_moves m ON m.event_id=e.id WHERE e.business_id=? AND e.kind='adjustment' AND e.voided=0 AND e.note=? AND m.item_id=?", [biz.id, `Stock count #${id}`, l.itemId]))[0];
    if (prior) { await d.execute("UPDATE stock_count_lines SET adjusted_event_id=?,posted_qty_milli=?,posted_value=? WHERE id=?", [prior.id, prior.q, prior.v, l.lineId]); posted++; value += prior.v; }
  }
  const { post, skipped } = adjustmentPlan((await getCount(id)).lines);
  for (const p of post) {
    const r = await adjustStock({ date, itemId: p.line.itemId, qtyMilli: p.qtyMilli, reason: "count", unitCost: p.qtyMilli > 0 && p.line.systemMilli <= 0 ? p.line.unitCost : undefined, note: `Stock count #${id}`, locationId: cur.head.location_id });
    await d.execute("UPDATE stock_count_lines SET adjusted_event_id=?,posted_qty_milli=?,posted_value=? WHERE id=?", [r.eventId, p.qtyMilli, r.value, p.line.lineId]);
    posted++; value += r.value;
  }
  await d.execute("UPDATE stock_counts SET status='finalised',finalised_by=?,finalised_at=CURRENT_TIMESTAMP WHERE id=? AND business_id=?", [userId ?? null, id, biz.id]);
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('STOCKTAKE','stock_count',?,?)", [String(id), JSON.stringify({ action: "finalised", posted, skipped: skipped.length, value, by: userId ?? null })]);
  return { posted, skipped: skipped.map(s => `${s.line.name}: ${s.skipReason}`), value };
}
export async function cancelCount(id: number, userId?: number): Promise<void> {
  const d = await db(), biz = await getActiveBusiness();
  if (!(await d.execute("UPDATE stock_counts SET status='cancelled' WHERE id=? AND business_id=? AND status='open'", [id, biz.id])).rowsAffected) throw new Error("Only an open count can be cancelled.");
  await d.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('STOCKTAKE','stock_count',?,?)", [String(id), JSON.stringify({ action: "cancelled", by: userId ?? null })]);
}
export { varianceMilli, varianceValue };
