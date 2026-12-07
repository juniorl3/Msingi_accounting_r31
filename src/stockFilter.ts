// Filtering for long stock lists. PURE: no database, no React.
export type StockStatus = "all" | "in" | "low" | "out";
export type Filterable = { name: string; category?: string; code?: string; qty_milli: number; reorder_milli: number };
export const STATUS_LABEL: Record<StockStatus, string> = { all: "All stock", in: "In stock", low: "Running low", out: "Out of stock" };

export function stockStatus(i: { qty_milli: number; reorder_milli: number }): Exclude<StockStatus, "all"> {
  if (i.qty_milli <= 0) return "out";
  return i.reorder_milli > 0 && i.qty_milli <= i.reorder_milli ? "low" : "in";
}
/** Category "" means all categories; "__none" means uncategorised. */
export function filterStock<T extends Filterable>(items: T[], f: { q?: string; category?: string; status?: StockStatus }): T[] {
  const q = (f.q ?? "").trim().toLowerCase(), cat = f.category ?? "", st = f.status ?? "all";
  return items.filter(i => {
    if (cat === "__none" ? (i.category ?? "") !== "" : cat && (i.category ?? "") !== cat) return false;
    if (st === "low" ? !(stockStatus(i) === "low" || stockStatus(i) === "out") : st !== "all" && stockStatus(i) !== st) return false;
    return !q || [i.name, i.category ?? "", i.code ?? ""].join(" ").toLowerCase().includes(q);
  });
}
/** The categories in use, sorted, so a filter never offers an empty choice. */
export function categoriesOf(items: Array<{ category?: string }>): string[] {
  return [...new Set(items.map(i => (i.category ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
export const PAGE = 25;
/** First `shown` rows, and how many are hidden. */
export function pageOf<T>(rows: T[], shown: number): { rows: T[]; hidden: number } {
  const n = Math.max(0, shown); return { rows: rows.slice(0, n), hidden: Math.max(0, rows.length - n) };
}
