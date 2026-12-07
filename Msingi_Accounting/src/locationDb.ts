// Stock locations storage. A transfer only moves stock between locations: it never changes an item's total quantity, its value or the ledger.
import { db, withTransaction } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { listItems } from "./itemsDb.ts";
import { checkTransfer, locationValues, splitStock } from "./locationRules.ts";
import type { ItemSplit, Loc, LocQty, TransferLine } from "./locationRules.ts";

export async function initialiseLocations() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_locations(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,name TEXT NOT NULL,is_main INTEGER NOT NULL DEFAULT 0,is_active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_location_name ON stock_locations(business_id,name COLLATE NOCASE) WHERE is_active=1");
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_location_qty(location_id INTEGER NOT NULL REFERENCES stock_locations(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL DEFAULT 0 CHECK(qty_milli>=0),PRIMARY KEY(location_id,item_id))`);
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_transfers(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,ref TEXT NOT NULL DEFAULT '',transfer_date TEXT NOT NULL,from_location INTEGER NOT NULL REFERENCES stock_locations(id),to_location INTEGER NOT NULL REFERENCES stock_locations(id),note TEXT NOT NULL DEFAULT '',is_void INTEGER NOT NULL DEFAULT 0,created_by INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute(`CREATE TABLE IF NOT EXISTS stock_transfer_lines(id INTEGER PRIMARY KEY AUTOINCREMENT,transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id),item_id INTEGER NOT NULL REFERENCES items(id),qty_milli INTEGER NOT NULL CHECK(qty_milli>0))`);
  const biz = await getActiveBusiness();
  if (!(await d.select<Array<{ n: number }>>("SELECT COUNT(*) n FROM stock_locations WHERE business_id=? AND is_main=1", [biz.id]))[0].n)
    await d.execute("INSERT INTO stock_locations(business_id,name,is_main) VALUES(?,?,1)", [biz.id, "Main store"]);
}
export async function listLocations(includeInactive = false): Promise<Loc[]> {
  const biz = await getActiveBusiness();
  return (await (await db()).select<Array<{ id: number; name: string; is_main: number; is_active: number }>>(`SELECT id,name,is_main,is_active FROM stock_locations WHERE business_id=? ${includeInactive ? "" : "AND is_active=1"} ORDER BY is_main DESC,name COLLATE NOCASE`, [biz.id]))
    .map(r => ({ id: r.id, name: r.name, isMain: !!r.is_main, active: !!r.is_active }));
}
export async function addLocation(name: string): Promise<number> {
  const n = name.trim(); if (!n) throw new Error("Enter a name for the location."); if (n.length > 40) throw new Error("The name is too long.");
  const biz = await getActiveBusiness(), d = await db();
  if ((await d.select<Array<{ id: number }>>("SELECT id FROM stock_locations WHERE business_id=? AND name=? COLLATE NOCASE AND is_active=1", [biz.id, n])).length) throw new Error(`${n} already exists.`);
  return Number((await d.execute("INSERT INTO stock_locations(business_id,name) VALUES(?,?)", [biz.id, n])).lastInsertId);
}
export async function renameLocation(id: number, name: string): Promise<void> {
  const n = name.trim(); if (!n) throw new Error("Enter a name."); const biz = await getActiveBusiness();
  try { if (!(await (await db()).execute("UPDATE stock_locations SET name=? WHERE id=? AND business_id=?", [n, id, biz.id])).rowsAffected) throw new Error("Location not found."); }
  catch (e) { if (/UNIQUE/i.test(String(e))) throw new Error(`${n} already exists.`); throw e; }
}
/** A location can be closed only when it holds no stock. The main store cannot be closed. */
export async function closeLocation(id: number): Promise<void> {
  const biz = await getActiveBusiness(), d = await db(), l = (await d.select<Array<{ is_main: number }>>("SELECT is_main FROM stock_locations WHERE id=? AND business_id=? AND is_active=1", [id, biz.id]))[0];
  if (!l) throw new Error("Location not found."); if (l.is_main) throw new Error("The main store cannot be closed.");
  if ((await d.select<Array<{ n: number }>>("SELECT COUNT(*) n FROM stock_location_qty WHERE location_id=? AND qty_milli>0", [id]))[0].n) throw new Error("This location still holds stock. Transfer it out first.");
  await d.execute("UPDATE stock_locations SET is_active=0 WHERE id=?", [id]);
}
async function locQty(): Promise<LocQty[]> { return (await (await db()).select<Array<{ location_id: number; item_id: number; qty_milli: number }>>("SELECT location_id,item_id,qty_milli FROM stock_location_qty WHERE qty_milli>0")).map(r => ({ locationId: r.location_id, itemId: r.item_id, qtyMilli: r.qty_milli })); }
export async function getLocationReport(): Promise<{ locations: Loc[]; split: ItemSplit[]; values: Record<number, number>; short: ItemSplit[] }> {
  const locations = await listLocations(), items = (await listItems(true)).filter(i => i.kind === "stock").map(i => ({ itemId: i.id, name: i.name, category: i.category, unit: i.unit, totalMilli: i.qty_milli, unitCost: i.qty_milli > 0 ? Math.round(i.value_tzs / (i.qty_milli / 1000)) : 0 }));
  const split = splitStock(items, locations, await locQty());
  return { locations, split, values: locationValues(split, locations), short: split.filter(s => s.mainShort) };
}

/** Moves stock between locations. All or nothing; quantities are checked against the source INSIDE the transaction. */
export async function transferStock(input: { date: string; fromId: number; toId: number; lines: TransferLine[]; note?: string }, userId?: number): Promise<{ id: number; ref: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Enter a valid date.");
  const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    const locs = await tx.select<Array<{ id: number; is_main: number }>>("SELECT id,is_main FROM stock_locations WHERE business_id=? AND is_active=1", [biz.id]);
    const from = locs.find(l => l.id === input.fromId), to = locs.find(l => l.id === input.toId);
    if (!from || !to) throw new Error("Choose two open locations.");
    const available: Record<number, number> = {}, names: Record<number, string> = {};
    for (const l of input.lines) {
      const it = (await tx.select<Array<{ name: string; qty_milli: number; kind: string }>>("SELECT name,qty_milli,kind FROM items WHERE id=? AND business_id=?", [l.itemId, biz.id]))[0];
      if (!it || it.kind !== "stock") throw new Error("Choose stock items only."); names[l.itemId] = it.name;
      const others = Number((await tx.select<Array<{ s: number }>>("SELECT COALESCE(SUM(qty_milli),0) s FROM stock_location_qty WHERE item_id=?", [l.itemId]))[0].s);
      const here = from.is_main ? it.qty_milli - others : Number((await tx.select<Array<{ q: number }>>("SELECT qty_milli q FROM stock_location_qty WHERE location_id=? AND item_id=?", [from.id, l.itemId]))[0]?.q ?? 0);
      available[l.itemId] = here;
    }
    const problems = checkTransfer(input.fromId, input.toId, input.lines, available, names); if (problems.length) throw new Error(problems.join(" "));
    const r = await tx.execute("INSERT INTO stock_transfers(business_id,transfer_date,from_location,to_location,note,created_by) VALUES(?,?,?,?,?,?)", [biz.id, input.date, from.id, to.id, input.note?.trim() ?? "", userId ?? null]);
    const id = Number(r.lastInsertId), ref = `TRF-${String(id).padStart(5, "0")}`;
    await tx.execute("UPDATE stock_transfers SET ref=? WHERE id=?", [ref, id]);
    for (const l of input.lines) {
      await tx.execute("INSERT INTO stock_transfer_lines(transfer_id,item_id,qty_milli) VALUES(?,?,?)", [id, l.itemId, l.qtyMilli]);
      await shift(tx, from, l.itemId, -l.qtyMilli); await shift(tx, to, l.itemId, l.qtyMilli);
    }
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('TRANSFER','stock_transfer',?,?)", [String(id), JSON.stringify({ ref, from: from.id, to: to.id, lines: input.lines, by: userId ?? null })]);
    return { id, ref };
  });
}
// The main store has no rows of its own: moving stock out of it means raising the other location, moving into it means lowering the other.
async function shift(tx: { execute: (sql: string, p?: unknown[]) => Promise<{ rowsAffected: number }> }, loc: { id: number; is_main: number }, itemId: number, delta: number) {
  if (loc.is_main) return;
  await tx.execute("INSERT INTO stock_location_qty(location_id,item_id,qty_milli) VALUES(?,?,?) ON CONFLICT(location_id,item_id) DO UPDATE SET qty_milli=qty_milli+excluded.qty_milli", [loc.id, itemId, delta > 0 ? delta : 0]);
  if (delta < 0) await tx.execute("UPDATE stock_location_qty SET qty_milli=qty_milli+? WHERE location_id=? AND item_id=?", [delta, loc.id, itemId]);
}
export async function listTransfers(limit = 100) {
  const biz = await getActiveBusiness();
  return (await db()).select<Array<{ id: number; ref: string; transfer_date: string; from_name: string; to_name: string; note: string; is_void: number; lines: string }>>(
    `SELECT t.id,t.ref,t.transfer_date,f.name from_name,o.name to_name,t.note,t.is_void,(SELECT GROUP_CONCAT(i.name||' x'||(l.qty_milli/1000.0),', ') FROM stock_transfer_lines l JOIN items i ON i.id=l.item_id WHERE l.transfer_id=t.id) lines FROM stock_transfers t JOIN stock_locations f ON f.id=t.from_location JOIN stock_locations o ON o.id=t.to_location WHERE t.business_id=? ORDER BY t.id DESC LIMIT ?`, [biz.id, limit]);
}
/** Undoes a transfer by moving the same quantities back, if they are still where the transfer put them. */
export async function voidTransfer(id: number, userId?: number): Promise<void> {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    const t = (await tx.select<Array<{ from_location: number; to_location: number; is_void: number }>>("SELECT from_location,to_location,is_void FROM stock_transfers WHERE id=? AND business_id=?", [id, biz.id]))[0];
    if (!t) throw new Error("Transfer not found."); if (t.is_void) throw new Error("This transfer is already undone.");
    const loc = async (lid: number) => (await tx.select<Array<{ id: number; is_main: number }>>("SELECT id,is_main FROM stock_locations WHERE id=?", [lid]))[0];
    const from = await loc(t.from_location), to = await loc(t.to_location);
    for (const l of await tx.select<Array<{ item_id: number; qty_milli: number }>>("SELECT item_id,qty_milli FROM stock_transfer_lines WHERE transfer_id=?", [id])) {
      const it = (await tx.select<Array<{ name: string; qty_milli: number }>>("SELECT name,qty_milli FROM items WHERE id=?", [l.item_id]))[0];
      const others = Number((await tx.select<Array<{ s: number }>>("SELECT COALESCE(SUM(qty_milli),0) s FROM stock_location_qty WHERE item_id=?", [l.item_id]))[0].s);
      const there = to.is_main ? it.qty_milli - others : Number((await tx.select<Array<{ q: number }>>("SELECT qty_milli q FROM stock_location_qty WHERE location_id=? AND item_id=?", [to.id, l.item_id]))[0]?.q ?? 0);
      if (there < l.qty_milli) throw new Error(`Cannot undo: only ${(Math.max(0, there) / 1000).toLocaleString()} of ${it.name} is left where it was sent.`);
      await shift(tx, to, l.item_id, -l.qty_milli); await shift(tx, from, l.item_id, l.qty_milli);
    }
    await tx.execute("UPDATE stock_transfers SET is_void=1 WHERE id=?", [id]);
    await tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES('TRANSFER','stock_transfer',?,?)", [String(id), JSON.stringify({ action: "undone", by: userId ?? null })]);
  });
}
