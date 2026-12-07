import { useEffect, useState } from "react";
import DateField from "./DateField";
import { Modal, msg } from "./ui";
import { localDate } from "./parties";
import { confirmDeposit, getCashPosition, getFlagDays, getTillLimit, listTransfers, reverseTransfer, sendToBank, setFlagDays, setTillLimit, withdrawFromBank } from "./cashBankDb";
import type { CashTransfer } from "./cashBankDb";
import { hasPerm, isViewOnly } from "./permissions";
import type { AppUser } from "./permissions";

type P = { money: (n: number) => string; onNotice: (m: string) => void; onChanged: () => void; user: AppUser; version: number };
const whole = (t: string) => { const n = Number(t.replace(/[, ]/g, "")); if (!t.trim() || !Number.isSafeInteger(n)) throw new Error("Enter whole TZS amounts only."); return n; };
type Pos = Awaited<ReturnType<typeof getCashPosition>>;

export default function CashBank(p: P) {
  const [pos, setPos] = useState<Pos | null>(null), [rows, setRows] = useState<CashTransfer[]>([]), [days, setDays] = useState(3), [limit, setLimit] = useState<number | null>(null);
  const [form, setForm] = useState<"send" | "withdraw" | null>(null), [confirm, setConfirm] = useState<CashTransfer | null>(null), [rev, setRev] = useState<CashTransfer | null>(null), [busy, setBusy] = useState(false);
  const view = isViewOnly(p.user), canSend = !view && hasPerm(p.user, "cashsend"), canConfirm = !view && hasPerm(p.user, "cashconfirm");
  async function load() { try { const [a, b, c, d] = await Promise.all([getCashPosition(), listTransfers(localDate()), getFlagDays(), getTillLimit()]); setPos(a); setRows(b); setDays(c); setLimit(d); } catch (e) { p.onNotice(msg(e)); } }
  useEffect(() => { void load(); }, [p.version]);
  const done = async (m: string) => { p.onNotice(m); await load(); p.onChanged(); };
  const [f, setF] = useState({ amount: "", date: localDate(), counted: "", note: "", ref: "", bank: "1010" }), [slip, setSlip] = useState(""), [cdate, setCdate] = useState(localDate()), [why, setWhy] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      if (form === "send") { const r = await sendToBank({ amount: whole(f.amount), date: f.date, note: f.note, counted: f.counted.trim() ? whole(f.counted) : undefined, bankCode: f.bank, userId: p.user.id }); setForm(null); await done(`${r.number} sent. It stays in Cash in Transit until someone confirms the bank slip.${r.overShort ? ` Till ${r.overShort < 0 ? "short" : "over"} by ${p.money(Math.abs(r.overShort))} recorded.` : ""}`); }
      else { const r = await withdrawFromBank({ amount: whole(f.amount), date: f.date, reference: f.ref, note: f.note, bankCode: f.bank, userId: p.user.id }); setForm(null); await done(`${r.number} recorded: cash taken out of the bank.`); }
    } catch (err) { p.onNotice(msg(err)); }
    setBusy(false);
  }
  return <section className="panel">
    <div className="panel-head"><div><h3>Cash to bank</h3><p>Cash leaves the till in step 1 and is confirmed at the bank, with the slip number, in step 2 by a different person. Nothing here changes sales, VAT or profit.</p></div>
      {canSend && <div style={{ display: "flex", gap: 8 }}><button className="primary" onClick={() => { setF({ amount: "", date: localDate(), counted: "", note: "", ref: "", bank: "1010" }); setForm("send"); }}>Send cash to bank</button><button className="secondary" onClick={() => { setF({ amount: "", date: localDate(), counted: "", note: "", ref: "", bank: "1010" }); setForm("withdraw"); }}>Take cash out of bank</button></div>}</div>
    {pos && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, marginBottom: 12 }}>
      <div className="analytics-block"><h4>Cash on hand</h4><b className={pos.overLimit ? "red-text" : ""}>{p.money(pos.cash)}</b>{pos.overLimit && <small className="red-text" style={{ display: "block" }}>Above the limit of {p.money(pos.limit!)}. Bank some cash.</small>}</div>
      <div className="analytics-block"><h4>In transit</h4><b>{p.money(pos.transit)}</b></div>
      <div className="analytics-block"><h4>Bank</h4><b>{p.money(pos.bank)}</b></div>
      <div className="analytics-block"><h4>Mobile money</h4><b>{p.money(pos.mobile)}</b></div></div>}
    {hasPerm(p.user, "accounting") && !view && <p className="muted" style={{ fontSize: 12 }}>Till limit: <input style={{ width: 110 }} defaultValue={limit ?? ""} placeholder="off" onBlur={async e => { try { const t = e.target.value.trim(); await setTillLimit(t ? whole(t) : null, p.user.id); await load(); } catch (err) { p.onNotice(msg(err)); } }} /> TZS · Flag unconfirmed deposits after <input style={{ width: 50 }} defaultValue={days} onBlur={async e => { try { await setFlagDays(Number(e.target.value), p.user.id); await load(); } catch (err) { p.onNotice(msg(err)); } }} /> days</p>}
    <div className="table-wrap"><table><thead><tr><th>NUMBER</th><th>DATE</th><th>TYPE</th><th className="right">AMOUNT</th><th>SENT BY</th><th>SLIP / REF</th><th>STATUS</th><th></th></tr></thead><tbody>
      {rows.map(r => <tr key={r.id}><td>{r.number}</td><td>{r.sendDate}</td><td>{r.kind === "deposit" ? "Cash to bank" : "From bank"}</td><td className="right">{p.money(r.amount)}</td><td>{r.sentBy}</td><td>{r.slipNo}</td>
        <td className={r.late ? "red-text" : ""}>{r.status === "in_transit" ? (r.late ? `In transit ${r.ageDays} days - not confirmed` : "In transit") : r.status === "banked" ? (r.kind === "deposit" ? `Banked ${r.confirmDate} by ${r.confirmedBy}` : "Done") : "Reversed"}</td>
        <td>{r.status === "in_transit" && canConfirm && <button className="text-button" onClick={() => { setSlip(""); setCdate(localDate()); setConfirm(r); }}>Confirm deposit</button>}{r.status !== "reversed" && canSend && <> <button className="text-button" onClick={() => { setWhy(""); setRev(r); }}>Reverse</button></>}</td></tr>)}
      {!rows.length && <tr><td colSpan={8} className="muted">No cash transfers yet.</td></tr>}</tbody></table></div>
    {form && <Modal eyebrow="CASH TO BANK" title={form === "send" ? "Send cash to the bank" : "Take cash out of the bank"} onClose={() => setForm(null)}><form onSubmit={submit}>
      <label>Amount (TZS)<input inputMode="numeric" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} required /></label>
      <label>Date<DateField type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
      <label>{form === "send" ? "Into" : "From"}<select value={f.bank} onChange={e => setF({ ...f, bank: e.target.value })}><option value="1010">Bank account</option><option value="1020">Mobile money</option></select></label>
      {form === "send" && <label>Cash counted in the till (optional)<input inputMode="numeric" value={f.counted} onChange={e => setF({ ...f, counted: e.target.value })} placeholder={pos ? `Books say ${pos.cash.toLocaleString("en-US")}` : ""} /></label>}
      {form === "withdraw" && <label>Cheque or withdrawal reference<input value={f.ref} onChange={e => setF({ ...f, ref: e.target.value })} required /></label>}
      <label>Note (optional)<input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
      {form === "send" && <p className="muted" style={{ fontSize: 12 }}>If you enter a count that differs from the books, the difference is recorded as Cash Over/Short, separately from the deposit.</p>}
      <button className="primary submit" disabled={busy}>{busy ? "Saving…" : form === "send" ? "Send to bank" : "Record withdrawal"}</button></form></Modal>}
    {confirm && <Modal eyebrow="CONFIRM DEPOSIT" title={`${confirm.number} · ${p.money(confirm.amount)}`} onClose={() => setConfirm(null)}><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await confirmDeposit({ id: confirm.id, slipNo: slip, date: cdate, userId: p.user.id }); setConfirm(null); await done(`${confirm.number} confirmed at the bank.`); } catch (err) { p.onNotice(msg(err)); } setBusy(false); }}>
      <label>Bank slip number<input value={slip} onChange={e => setSlip(e.target.value)} required /></label><label>Date banked<DateField type="date" value={cdate} onChange={e => setCdate(e.target.value)} /></label>
      <p className="muted" style={{ fontSize: 12 }}>Sent by {confirm.sentBy || "an unknown user"}. A different person confirms it (the owner may do both).</p><button className="primary submit" disabled={busy}>Confirm deposit</button></form></Modal>}
    {rev && <Modal eyebrow="REVERSE" title={`Reverse ${rev.number}`} onClose={() => setRev(null)}><form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await reverseTransfer(rev.id, localDate(), why, p.user.id); setRev(null); await done(`${rev.number} reversed.`); } catch (err) { p.onNotice(msg(err)); } setBusy(false); }}>
      <label>Why is it being reversed?<input value={why} onChange={e => setWhy(e.target.value)} required /></label><button className="primary submit" disabled={busy || !why.trim()}>Reverse</button></form></Modal>}
  </section>;
}
