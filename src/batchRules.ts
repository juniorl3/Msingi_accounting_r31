// Batch and expiry rules. PURE. A batch is a label on received stock (batch number + expiry date). Stock QUANTITIES still come from the stock records,
// so batches can never disagree with the ledger: the quantity left in each batch is DERIVED by assuming the earliest-expiry stock is sold first (FEFO).
export type Batch = { id: number; itemId: number; batchNo: string; expiry: string | null; receivedMilli: number; receivedOn: string };
export type BatchLeft = Batch & { leftMilli: number };

const dayNo = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
export const daysUntil = (expiry: string, today: string) => dayNo(expiry) - dayNo(today);

/** Order stock is assumed to leave: earliest expiry first, no-expiry last, then the older delivery. */
const sellOrder = (a: Batch, b: Batch) => (a.expiry ?? "9999-12-31").localeCompare(b.expiry ?? "9999-12-31") || a.receivedOn.localeCompare(b.receivedOn) || a.id - b.id;

/** What is left in each batch of ONE item given its quantity on hand. Fills from the batch that sells LAST backwards, so the stock that remains is the youngest. Unbatched = on hand not covered by any batch. */
export function allocate(onHandMilli: number, batches: Batch[]): { left: BatchLeft[]; unbatchedMilli: number } {
  let remaining = Math.max(0, onHandMilli); const left = new Map<number, number>();
  for (const b of [...batches].sort(sellOrder).reverse()) { const take = Math.min(b.receivedMilli, remaining); left.set(b.id, take); remaining -= take; }
  return { left: [...batches].sort(sellOrder).map(b => ({ ...b, leftMilli: left.get(b.id) ?? 0 })), unbatchedMilli: remaining };
}

export type ExpiryStatus = "expired" | "soon" | "ok" | "none";
export const expiryStatus = (expiry: string | null, today: string, warnDays: number): ExpiryStatus => expiry === null ? "none" : daysUntil(expiry, today) < 0 ? "expired" : daysUntil(expiry, today) <= warnDays ? "soon" : "ok";

export type ExpiryRow = BatchLeft & { name: string; unit: string; unitCost: number; status: ExpiryStatus; daysLeft: number | null; value: number };
/** One row per batch with stock still in it, worst first: expired, then soonest to expire. */
export function expiryReport(items: Array<{ itemId: number; name: string; unit: string; qtyMilli: number; unitCost: number }>, batches: Batch[], today: string, warnDays: number): { rows: ExpiryRow[]; expiredValue: number; soonValue: number; unbatched: Array<{ itemId: number; name: string; unit: string; qtyMilli: number }> } {
  const rows: ExpiryRow[] = [], unbatched: Array<{ itemId: number; name: string; unit: string; qtyMilli: number }> = [];
  for (const it of items) {
    const mine = batches.filter(b => b.itemId === it.itemId); if (!mine.length) continue;
    const a = allocate(it.qtyMilli, mine);
    for (const b of a.left) if (b.leftMilli > 0) rows.push({ ...b, name: it.name, unit: it.unit, unitCost: it.unitCost, status: expiryStatus(b.expiry, today, warnDays), daysLeft: b.expiry === null ? null : daysUntil(b.expiry, today), value: Math.round(b.leftMilli / 1000 * it.unitCost) });
    if (a.unbatchedMilli > 0) unbatched.push({ itemId: it.itemId, name: it.name, unit: it.unit, qtyMilli: a.unbatchedMilli });
  }
  const rank: Record<ExpiryStatus, number> = { expired: 0, soon: 1, ok: 2, none: 3 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9) || a.name.localeCompare(b.name));
  return { rows, expiredValue: rows.filter(r => r.status === "expired").reduce((s, r) => s + r.value, 0), soonValue: rows.filter(r => r.status === "soon").reduce((s, r) => s + r.value, 0), unbatched };
}

/** Plain-language problems with a new batch entry; empty means fine. */
export function checkBatch(b: { batchNo: string; expiry: string | null; receivedMilli: number; receivedOn: string }): string[] {
  const p: string[] = [];
  if (!b.batchNo.trim()) p.push("Enter the batch or lot number.");
  if (b.batchNo.trim().length > 40) p.push("The batch number is too long.");
  if (!Number.isSafeInteger(b.receivedMilli) || b.receivedMilli <= 0) p.push("Enter the quantity in this batch.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.receivedOn)) p.push("Enter the date received.");
  if (b.expiry !== null) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expiry)) p.push("Enter a valid expiry date or leave it empty."); else if (/^\d{4}-\d{2}-\d{2}$/.test(b.receivedOn) && b.expiry < b.receivedOn) p.push("This batch had already expired when it was received. Check the dates."); }
  return p;
}
