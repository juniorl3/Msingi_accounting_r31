import type { CashParts } from "./dashboardDb";

const LINES: Array<[keyof CashParts, string, string]> = [["cash", "Cash on hand", "In the till or safe"], ["transit", "In transit", "Sent to the bank, slip not confirmed yet"], ["bank", "Bank", "Confirmed at the bank"], ["mobile", "Mobile money", "Wallet balances"]];
/** Where the money is, by place. The four parts add up to the "Cash & bank" total. */
export function CashSplit({ parts, money, limit, over, onOpen }: { parts: CashParts; money: (n: number) => string; limit: number | null; over: boolean; onOpen?: () => void }) {
  const total = parts.cash + parts.transit + parts.bank + parts.mobile;
  return <section className="panel" style={{ marginTop: 14 }}>
    <div className="panel-head"><div><h3>Where your money is</h3><p>Total {money(total)} across cash, bank and mobile money.</p></div>{onOpen && <button className="text-button" onClick={onOpen}>Cash to bank →</button>}</div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 10 }}>
      {LINES.map(([k, label, hint]) => { const warn = (k === "cash" && over) || (k === "transit" && parts.transit !== 0); return <div key={k} className="analytics-block" style={{ margin: 0 }}>
        <span style={{ fontSize: 12, color: "#59697a" }}>{label}</span>
        <b style={{ display: "block", fontSize: 18, color: parts[k] < 0 ? "#b4483a" : k === "cash" && over ? "#b4483a" : "#172334" }}>{money(parts[k])}</b>
        <small style={{ color: warn ? "#b4483a" : "#8995a3" }}>{k === "cash" && over ? `Above the limit of ${money(limit ?? 0)}. Bank some cash.` : k === "transit" && parts.transit !== 0 ? "Waiting for the bank slip" : parts[k] < 0 ? "Below zero: check the entries" : hint}</small></div>; })}
    </div></section>;
}
