import { STATUS_LABEL } from "./stockFilter";
import type { StockStatus } from "./stockFilter";

export type StockFilterState = { q: string; category: string; status: StockStatus };
export const NO_FILTER: StockFilterState = { q: "", category: "", status: "all" };
type P = { value: StockFilterState; onChange: (v: StockFilterState) => void; categories: string[]; shown: number; total: number; noStatus?: boolean; placeholder?: string };

/** Search + category + status for any long stock list, with a count and a one-click clear. */
export default function StockFilterBar({ value, onChange, categories, shown, total, noStatus, placeholder }: P) {
  const set = (p: Partial<StockFilterState>) => onChange({ ...value, ...p });
  const active = value.q || value.category || value.status !== "all";
  return <div className="filter-bar" role="search">
    <input type="search" aria-label="Search" placeholder={placeholder ?? "Search name, code or category"} value={value.q} onChange={e => set({ q: e.target.value })} />
    <select aria-label="Category" value={value.category} onChange={e => set({ category: e.target.value })}>
      <option value="">All categories</option>{categories.map(c => <option key={c} value={c}>{c}</option>)}<option value="__none">Uncategorised</option></select>
    {!noStatus && <select aria-label="Stock status" value={value.status} onChange={e => set({ status: e.target.value as StockStatus })}>
      {(Object.keys(STATUS_LABEL) as StockStatus[]).map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>}
    <span className="filter-count" aria-live="polite">{active ? `${shown} of ${total}` : `${total}`} item{total === 1 ? "" : "s"}</span>
    {active && <button type="button" className="text-button" onClick={() => onChange(NO_FILTER)}>Clear filters</button>}
  </div>;
}
