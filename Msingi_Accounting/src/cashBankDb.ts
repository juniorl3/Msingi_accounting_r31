// Cash to bank. Cash leaves the till in one step (Dr Cash in Transit, Cr Cash on Hand) and reaches the bank in a second step by a different
// person (Dr Bank, Cr Cash in Transit) with the bank slip number. Cash in Transit is empty when everything sent has been confirmed.
import { db, withTransaction, insertedId } from "./db.ts";
import type { Conn } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { insertJournal, reverseJournalEntry } from "./ledger.ts";
import type { IntegrityCheck } from "./ledger.ts";
import { checkDate } from "./itemsDb.ts";
import { hasPerm, parsePerms } from "./permissions.ts";
import type { Perm } from "./permissions.ts";
import { checkSend, daysBetween, flagLate } from "./cashBankLogic.ts";

const CASH = "1000", TRANSIT = "1030", OVERSHORT = "6950";
export type CashTransfer = { id: number; number: string; kind: "deposit" | "withdrawal"; amount: number; sendDate: string; slipNo: string; bankCode: string; note: string; status: "in_transit" | "banked" | "reversed"; sentBy: string; confirmedBy: string; confirmDate: string; overShort: number; ageDays: number; late: boolean };

const audit = (tx: Conn, type: string, id: number | string, details: unknown) => tx.execute("INSERT INTO audit_log(event_type,entity_type,entity_id,details) VALUES(?,?,?,?)", [type, "cash_transfer", String(id), JSON.stringify(details)]);
async function needRight(tx: Conn, userId: number | undefined, perm: Perm, what: string) {
  if (userId === undefined) return null;
  const u = (await tx.select<Array<{ id: number; role: string; perms: string; active: number }>>("SELECT id,role,perms,is_active active FROM users WHERE id=?", [userId]))[0];
  if (!u || !u.active) throw new Error("That user cannot do this.");
  if (u.perms.includes("@accountant")) throw new Error("An accountant can look but not change anything.");
  if (!hasPerm({ role: u.role as never, perms: parsePerms(u.perms) }, perm)) throw new Error(`You do not have the right to ${what}.`);
  return { id: u.id, role: u.role };
}
async function bal(tx: Conn, code: string) {
  return Number((await tx.select<Array<{ b: number }>>("SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id JOIN journal_entries j ON j.id=l.journal_entry_id WHERE a.code=? AND j.status IN ('posted','reversed')", [code]))[0].b);
}
async function setting(key: string, dflt: number | null): Promise<number | null> {
  const biz = await getActiveBusiness(), r = await (await db()).select<Array<{ value: string }>>("SELECT value FROM business_settings WHERE business_id=? AND key=?", [biz.id, key]);
  const v = r[0]?.value; return v === undefined ? dflt : v === "off" || v === "" ? null : Number(v);
}
async function putSetting(key: string, v: number | null, userId?: number) {
  const biz = await getActiveBusiness();
  await withTransaction(async tx => {
    await needRight(tx, userId, "accounting", "change cash settings");
    await tx.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,?,?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, key, v === null ? "off" : String(v)]);
  });
}
/** The most cash the till should hold. null = no limit. Default TZS 500,000. */
export const getTillLimit = () => setting("till_limit", 500_000);
export async function setTillLimit(v: number | null, userId?: number) { if (v !== null && (!Number.isSafeInteger(v) || v < 0)) throw new Error("Enter the limit in whole TZS."); await putSetting("till_limit", v, userId); }
/** After how many days a deposit that is still not confirmed is flagged. Default 3. */
export async function getFlagDays() { return (await setting("transit_flag_days", 3)) ?? 3; }
export async function setFlagDays(v: number, userId?: number) { if (!Number.isInteger(v) || v < 1 || v > 60) throw new Error("Enter a number of days from 1 to 60."); await putSetting("transit_flag_days", v, userId); }

export async function initialiseCashBank() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS cash_transfers(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,number TEXT NOT NULL UNIQUE,kind TEXT NOT NULL CHECK(kind IN ('deposit','withdrawal')),amount_tzs INTEGER NOT NULL CHECK(amount_tzs>0),send_date TEXT NOT NULL,slip_no TEXT NOT NULL DEFAULT '',bank_code TEXT NOT NULL DEFAULT '1010',note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'in_transit' CHECK(status IN ('in_transit','banked','reversed')),sent_by INTEGER,send_journal_id INTEGER,over_short_tzs INTEGER NOT NULL DEFAULT 0,confirmed_by INTEGER,confirm_date TEXT,confirm_journal_id INTEGER,reversed_reason TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_cash_transfers_status ON cash_transfers(status)");
}
async function nextNumber(tx: Conn) { const r = await tx.select<Array<{ n: number }>>("SELECT COALESCE(MAX(id),0)+1 n FROM cash_transfers"); return "CB-" + String(r[0]?.n ?? 1).padStart(5, "0"); }
const BANKS = ["1010", "1020"];

export type SendInput = { amount: number; date: string; note?: string; userId?: number; /** Cash counted in the till before taking this out. A difference from the books is recorded as Cash Over/Short. */ counted?: number; bankCode?: string };
/** Step 1: cash leaves the till. */
export async function sendToBank(input: SendInput) {
  checkDate(input.date); const biz = await getActiveBusiness();
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "cashsend", "send cash to the bank");
    const bank = input.bankCode ?? "1010"; if (!BANKS.includes(bank)) throw new Error("Choose bank or mobile money.");
    const book = await bal(tx, CASH), c = checkSend({ amount: input.amount, book, counted: input.counted });
    const number = await nextNumber(tx);
    if (c.overShort !== 0) {
      const short = c.overShort < 0, n = Math.abs(c.overShort);
      await insertJournal({ date: input.date, description: `${number}: till ${short ? "short" : "over"} by ${n.toLocaleString("en-US")} at count`, sourceType: "cash_over_short", sourceId: number,
        lines: short ? [{ accountCode: OVERSHORT, debitTzs: n }, { accountCode: CASH, creditTzs: n }] : [{ accountCode: CASH, debitTzs: n }, { accountCode: OVERSHORT, creditTzs: n }] }, tx);
    }
    const j = await insertJournal({ date: input.date, description: `${number}: cash sent to the bank${input.note ? ` (${input.note.trim()})` : ""}`, sourceType: "cash_transfer", sourceId: number, lines: [{ accountCode: TRANSIT, debitTzs: input.amount }, { accountCode: CASH, creditTzs: input.amount }] }, tx);
    const ins = await tx.execute("INSERT INTO cash_transfers(business_id,number,kind,amount_tzs,send_date,bank_code,note,sent_by,send_journal_id,over_short_tzs) VALUES(?,?,'deposit',?,?,?,?,?,?,?)", [biz.id, number, input.amount, input.date, bank, (input.note ?? "").trim(), input.userId ?? null, j.id, c.overShort]);
    const id = insertedId(ins, "cash transfer");
    await audit(tx, "CREATE", id, { number, amount: input.amount, overShort: c.overShort, by: input.userId ?? null });
    return { id, number, overShort: c.overShort };
  });
}
export type ConfirmInput = { id: number; slipNo: string; date: string; userId?: number };
/** Step 2: the bank has the money. A different person from the sender confirms it (the owner may do both). */
export async function confirmDeposit(input: ConfirmInput) {
  checkDate(input.date);
  return withTransaction(async tx => {
    const u = await needRight(tx, input.userId, "cashconfirm", "confirm deposits");
    const t = (await tx.select<Array<{ id: number; number: string; amount_tzs: number; send_date: string; status: string; sent_by: number | null; bank_code: string; kind: string }>>("SELECT id,number,amount_tzs,send_date,status,sent_by,bank_code,kind FROM cash_transfers WHERE id=?", [input.id]))[0];
    if (!t || t.kind !== "deposit") throw new Error("Deposit not found.");
    if (t.status !== "in_transit") throw new Error(`${t.number} is ${t.status === "banked" ? "already confirmed" : "reversed"}.`);
    if (!input.slipNo.trim()) throw new Error("Enter the bank slip number.");
    if (input.date < t.send_date) throw new Error(`The deposit date cannot be before it was sent (${t.send_date}).`);
    if (u && u.role !== "owner" && t.sent_by === u.id) throw new Error("The person who sent the cash cannot confirm it. Ask someone else to confirm the deposit.");
    const j = await insertJournal({ date: input.date, description: `${t.number}: deposited at the bank, slip ${input.slipNo.trim()}`, sourceType: "cash_transfer", sourceId: t.number, lines: [{ accountCode: t.bank_code, debitTzs: t.amount_tzs }, { accountCode: TRANSIT, creditTzs: t.amount_tzs }] }, tx);
    await tx.execute("UPDATE cash_transfers SET status='banked',slip_no=?,confirmed_by=?,confirm_date=?,confirm_journal_id=? WHERE id=?", [input.slipNo.trim(), input.userId ?? null, input.date, j.id, t.id]);
    await audit(tx, "UPDATE", t.id, { number: t.number, confirmed: true, slip: input.slipNo.trim(), by: input.userId ?? null });
    return { number: t.number };
  });
}
export type WithdrawInput = { amount: number; date: string; reference: string; note?: string; userId?: number; bankCode?: string };
/** Cash taken out of the bank into the till. One step, because the money is in hand. */
export async function withdrawFromBank(input: WithdrawInput) {
  checkDate(input.date); const biz = await getActiveBusiness();
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Error("Enter the amount in whole TZS.");
  if (!input.reference.trim()) throw new Error("Enter the cheque, slip or withdrawal reference.");
  return withTransaction(async tx => {
    await needRight(tx, input.userId, "cashsend", "take cash out of the bank");
    const bank = input.bankCode ?? "1010"; if (!BANKS.includes(bank)) throw new Error("Choose bank or mobile money.");
    const have = await bal(tx, bank); if (input.amount > have) throw new Error(`The account holds only TZS ${have.toLocaleString("en-US")} in the books.`);
    const number = await nextNumber(tx);
    const j = await insertJournal({ date: input.date, description: `${number}: cash withdrawn from the bank, ref ${input.reference.trim()}`, sourceType: "cash_transfer", sourceId: number, lines: [{ accountCode: CASH, debitTzs: input.amount }, { accountCode: bank, creditTzs: input.amount }] }, tx);
    const ins = await tx.execute("INSERT INTO cash_transfers(business_id,number,kind,amount_tzs,send_date,slip_no,bank_code,note,status,sent_by,send_journal_id,confirmed_by,confirm_date) VALUES(?,?,'withdrawal',?,?,?,?,?,'banked',?,?,?,?)", [biz.id, number, input.amount, input.date, input.reference.trim(), bank, (input.note ?? "").trim(), input.userId ?? null, j.id, input.userId ?? null, input.date]);
    const id = insertedId(ins, "cash transfer"); await audit(tx, "CREATE", id, { number, withdrawal: input.amount, by: input.userId ?? null });
    return { id, number };
  });
}
/** Mistakes are reversed, never edited. A banked deposit reverses both of its journals. */
export async function reverseTransfer(id: number, date: string, reason: string, userId?: number) {
  checkDate(date); if (!reason.trim()) throw new Error("A reason is required.");
  return withTransaction(async tx => {
    await needRight(tx, userId, "cashsend", "reverse cash transfers");
    const t = (await tx.select<Array<{ id: number; number: string; status: string; send_journal_id: number; confirm_journal_id: number | null }>>("SELECT id,number,status,send_journal_id,confirm_journal_id FROM cash_transfers WHERE id=?", [id]))[0];
    if (!t) throw new Error("Transfer not found."); if (t.status === "reversed") throw new Error(`${t.number} is already reversed.`);
    if (t.confirm_journal_id) await reverseJournalEntry(t.confirm_journal_id, date, `${t.number}: ${reason.trim()}`, tx);
    await reverseJournalEntry(t.send_journal_id, date, `${t.number}: ${reason.trim()}`, tx);
    await tx.execute("UPDATE cash_transfers SET status='reversed',reversed_reason=? WHERE id=?", [reason.trim(), id]);
    await audit(tx, "UPDATE", id, { number: t.number, reversed: reason.trim(), by: userId ?? null });
  });
}
export async function listTransfers(today: string, limit = 200): Promise<CashTransfer[]> {
  const d = await db(), biz = await getActiveBusiness(), days = await getFlagDays();
  const rows = await d.select<Array<{ id: number; number: string; kind: "deposit" | "withdrawal"; amount_tzs: number; send_date: string; slip_no: string; bank_code: string; note: string; status: CashTransfer["status"]; s: string | null; c: string | null; confirm_date: string | null; over_short_tzs: number }>>(
    `SELECT t.id,t.number,t.kind,t.amount_tzs,t.send_date,t.slip_no,t.bank_code,t.note,t.status,s.name s,c.name c,t.confirm_date,t.over_short_tzs FROM cash_transfers t LEFT JOIN users s ON s.id=t.sent_by LEFT JOIN users c ON c.id=t.confirmed_by WHERE t.business_id=? ORDER BY t.id DESC LIMIT ?`, [biz.id, limit]);
  return rows.map(r => ({ id: r.id, number: r.number, kind: r.kind, amount: r.amount_tzs, sendDate: r.send_date, slipNo: r.slip_no, bankCode: r.bank_code, note: r.note, status: r.status, sentBy: r.s ?? "", confirmedBy: r.c ?? "", confirmDate: r.confirm_date ?? "", overShort: r.over_short_tzs,
    ageDays: r.status === "in_transit" ? daysBetween(r.send_date, today) : 0, late: r.status === "in_transit" && flagLate(r.send_date, today, days) }));
}
export async function getCashPosition() {
  const d = await db(), tx = d as unknown as Conn, limit = await getTillLimit();
  const cash = await bal(tx, CASH), transit = await bal(tx, TRANSIT), bank = await bal(tx, "1010"), mobile = await bal(tx, "1020");
  return { cash, transit, bank, mobile, limit, overLimit: limit !== null && cash > limit };
}
export async function cashBankChecks(today = new Date().toISOString().slice(0, 10)): Promise<IntegrityCheck[]> {
  const d = await db(), out: IntegrityCheck[] = [], tx = d as unknown as Conn;
  const transit = await bal(tx, TRANSIT);
  const open = Number((await d.select<Array<{ v: number }>>("SELECT COALESCE(SUM(amount_tzs),0) v FROM cash_transfers WHERE status='in_transit' AND kind='deposit'"))[0].v);
  out.push({ name: "Cash in Transit equals the deposits sent but not yet confirmed", ok: transit === open, detail: transit === open ? `TZS ${transit.toLocaleString("en-US")} is still on its way to the bank.` : `Books show ${transit.toLocaleString("en-US")}, deposits list ${open.toLocaleString("en-US")}. Check manual entries to account 1030.` });
  const late = (await listTransfers(today, 500)).filter(t => t.late);
  out.push({ name: "No deposit has waited too long for the bank slip", ok: late.length === 0, detail: late.length ? `Not confirmed after ${await getFlagDays()} days: ${late.slice(0, 5).map(t => t.number).join(", ")}` : "All deposits are confirmed in time." });
  return out;
}
