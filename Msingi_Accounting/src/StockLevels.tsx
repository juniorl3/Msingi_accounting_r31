import { useEffect, useState } from "react";
import { listItems } from "./itemsDb";
import { getOnOrder } from "./purchasingDb";
import { fmtQty } from "./itemsCalc";
import { msg } from "./ui";
import { useSplit } from "./useSplit";
import StockFilterBar, { NO_FILTER } from "./StockFilterBar";
import type { StockFilterState } from "./StockFilterBar";
import { categoriesOf, filterStock } from "./stockFilter";

/** Read-only stock levels: quantities only, never cost or value, and nothing can be changed here. */
type Row = { id: number; name: string; category: string; unit: string; onHand: number; reorder: number; qty_milli: number; reorder_milli: number; onOrder: number };
export default function StockLevels({ version }: { version?: number }) {
  const [rows, setRows] = useState<Row[]>([]), SP = useSplit(version), [f, setF] = useState<StockFilterState>(NO_FILTER), [err, setErr] = useState("");
  useEffect(() => {
    (async () => {
      const [items, oo] = await Promise.all([listItems(false), getOnOrder()]), ord = new Map(oo.map(o => [o.itemId, o.onOrder]));
      setRows(items.filter(i => i.kind === "stock").map(i => ({ id: i.id, name: i.name, category: i.category, unit: i.unit, qty_milli: i.qty_milli, reorder_milli: i.reorder_milli, onHand: i.qty_milli, reorder: i.reorder_milli, onOrder: ord.get(i.id) ?? 0 })));
    })().catch(e => setErr(msg(e)));
  }, [version]);
  const shown = filterStock<Row>(rows, f), cats = categoriesOf(rows);
  return (
    <div className="card">
      <h3>Stock levels</h3>
      <p className="muted">Quantities only. Costs and values are not shown and nothing can be changed on this page.</p>
      {err && <p className="error">{err}</p>}
      <StockFilterBar value={f} onChange={setF} categories={cats} shown={shown.length} total={rows.length} />
      <div className="scroll-y"><table><thead><tr><th>Item</th><th>Category</th><th className="right">On hand</th>{SP.multi && SP.locs.map(l => <th key={l.id} className="right">{l.name}</th>)}<th className="right">Reorder at</th><th className="right">On order</th><th>Status</th></tr></thead>
        <tbody>{shown.map(r => <tr key={r.id}><td>{r.name}</td><td>{r.category}</td><td className="right">{fmtQty(r.onHand)} {r.unit}</td>{SP.multi && SP.locs.map(l => <td key={l.id} className="right">{fmtQty(SP.qty(r.id, l.id))}</td>)}<td className="right">{r.reorder ? fmtQty(r.reorder) : ""}</td><td className="right">{r.onOrder ? fmtQty(r.onOrder) : ""}</td>
          <td>{r.onHand <= 0 ? "Out of stock" : r.reorder > 0 && r.onHand <= r.reorder ? "Low" : "OK"}</td></tr>)}
          {!shown.length && <tr><td colSpan={6 + (SP.multi ? SP.locs.length : 0)} className="muted">No items.</td></tr>}</tbody></table></div>
    </div>
  );
}
