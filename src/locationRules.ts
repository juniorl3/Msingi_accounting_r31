// Multiple stock locations. PURE. The stock records hold ONE total per item (items.qty_milli), and sales, purchases and adjustments change that total.
// Locations are a split of the total: every NON-main location holds an explicit quantity, and the MAIN location is whatever is left (total minus the others).
// So sales, purchases and the ledger never need to know about locations, and the split can never disagree with the total.
export type Loc = { id: number; name: string; isMain: boolean; active: boolean };
export type ItemTotal = { itemId: number; name: string; category?: string; unit: string; totalMilli: number; unitCost: number };
export type LocQty = { locationId: number; itemId: number; qtyMilli: number };

export type ItemSplit = { itemId: number; name: string; category?: string; unit: string; totalMilli: number; unitCost: number; byLocation: Record<number, number>; mainShort: boolean };
/** Quantity of every item in every location. mainShort = the main store would be below zero: sales took stock that was recorded as held elsewhere. */
export function splitStock(items: ItemTotal[], locs: Loc[], qty: LocQty[]): ItemSplit[] {
  const main = locs.find(l => l.isMain)?.id;
  return items.map(it => {
    const by: Record<number, number> = {}; let others = 0;
    for (const l of locs) if (!l.isMain) { const q = qty.find(x => x.locationId === l.id && x.itemId === it.itemId)?.qtyMilli ?? 0; by[l.id] = q; others += q; }
    const mainQty = it.totalMilli - others; if (main !== undefined) by[main] = mainQty;
    return { ...it, byLocation: by, mainShort: mainQty < 0 };
  });
}
export type TransferLine = { itemId: number; qtyMilli: number };
/** Problems with a proposed transfer, in plain words. `available` is the quantity in the source location right now, by item. */
export function checkTransfer(fromId: number, toId: number, lines: TransferLine[], available: Record<number, number>, names: Record<number, string>): string[] {
  const p: string[] = [];
  if (!fromId || !toId) p.push("Choose where the stock comes from and where it goes.");
  else if (fromId === toId) p.push("The two locations must be different.");
  if (!lines.length) p.push("Add at least one item.");
  const seen = new Set<number>();
  for (const l of lines) {
    if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli <= 0) { p.push(`Enter a quantity above zero for ${names[l.itemId] ?? "each item"}.`); continue; }
    if (seen.has(l.itemId)) p.push(`${names[l.itemId] ?? "An item"} is listed twice.`); seen.add(l.itemId);
    if (l.qtyMilli > (available[l.itemId] ?? 0)) p.push(`Only ${(Math.max(0, available[l.itemId] ?? 0) / 1000).toLocaleString()} of ${names[l.itemId] ?? "that item"} is available in the source location.`);
  }
  return p;
}
/** Value of stock held in each location at average cost. */
export function locationValues(split: ItemSplit[], locs: Loc[]): Record<number, number> {
  const out: Record<number, number> = {}; for (const l of locs) out[l.id] = 0;
  for (const s of split) for (const l of locs) out[l.id] += Math.round((s.byLocation[l.id] ?? 0) / 1000 * s.unitCost);
  return out;
}

export type TransferTip = { itemId: number; name: string; unit: string; toName: string; toMilli: number; fromName: string; fromMilli: number; elsewhereMilli: number; suggestMilli: number };
/** Items the selling place (the main store) is out of or low on while another location still holds stock: the answer is a transfer, not a purchase.
 *  Low = at or below the item's warning level. With a warning level the suggestion brings the main store up to twice that level (never more than the others hold); without one only an empty main store is flagged and no quantity is suggested. */
export function transferTips(split: ItemSplit[], locs: Loc[], reorderMilli: Record<number, number>): TransferTip[] {
  const main = locs.find(l => l.isMain); if (!main || locs.filter(l => l.active).length < 2) return [];
  const out: TransferTip[] = [];
  for (const s of split) {
    const here = s.byLocation[main.id] ?? 0, warn = reorderMilli[s.itemId] ?? 0;
    const others = locs.filter(l => !l.isMain && l.active).map(l => ({ l, q: s.byLocation[l.id] ?? 0 })).filter(x => x.q > 0).sort((a, b) => b.q - a.q);
    const elsewhere = others.reduce((t, x) => t + x.q, 0);
    if (!elsewhere || !(here <= 0 || (warn > 0 && here <= warn))) continue;
    const suggest = warn > 0 ? Math.min(elsewhere, Math.max(warn * 2 - Math.max(0, here), 1000)) : 0;
    out.push({ itemId: s.itemId, name: s.name, unit: s.unit, toName: main.name, toMilli: here, fromName: others[0].l.name, fromMilli: others[0].q, elsewhereMilli: elsewhere, suggestMilli: suggest });
  }
  return out.sort((a, b) => (a.toMilli <= 0 ? 0 : 1) - (b.toMilli <= 0 ? 0 : 1) || a.name.localeCompare(b.name));
}
