import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), Dash = await imp("dashboardDb.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), PU = await imp("purchasingDb.ts"), CB = await imp("cashBankDb.ts"), PM = await imp("permissions.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await PU.initialisePurchasing(); await CB.initialiseCashBank();
const d = await D.db(); const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
const bal = async (code: string) => Number((await sel(`SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id JOIN journal_entries j ON j.id=l.journal_entry_id WHERE a.code=? AND j.status IN ('posted','reversed')`, [code]))[0].b);
const owner = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const m1 = await U.createUser({ name: "Mary Manager", username: "mary", role: "manager", secret: "mary-pass-1" }, owner);
const m2 = await U.createUser({ name: "Musa Manager", username: "musa", role: "manager", secret: "musa-pass-1" }, owner);
const cash = await U.createUser({ name: "Cathy Cashier", username: "cathy", role: "cashier", secret: "cathy-pass-1" }, owner);
assert.ok((await sel("SELECT code FROM accounts WHERE code IN ('1030','6950')")).length === 2, "new accounts exist");
await L.insertJournal({ date: "2026-12-01", description: "Takings", lines: [{ accountCode: "1000", debitTzs: 800_000 }, { accountCode: "3000", creditTzs: 800_000 }] });
assert.equal((await CB.getCashPosition()).overLimit, true, "800,000 is above the default 500,000 limit"); assert.equal(await CB.getTillLimit(), 500_000);

// rights
await assert.rejects(CB.sendToBank({ amount: 100_000, date: "2026-12-02", userId: cash }), /right to send cash/);
await assert.rejects(CB.sendToBank({ amount: 900_000, date: "2026-12-02", userId: m1 }), /holds only TZS 800,000/);
// step 1
const s = await CB.sendToBank({ amount: 500_000, date: "2026-12-02", userId: m1, note: "Evening takings" });
assert.equal(await bal("1000"), 300_000); assert.equal(await bal("1030"), 500_000); assert.equal(await bal("1010"), 0, "not at the bank yet");
assert.equal((await CB.getCashPosition()).overLimit, false);
for (const c of await CB.cashBankChecks("2026-12-03")) assert.ok(c.ok, c.name + c.detail);
// flagged when not confirmed in time
let late = (await CB.cashBankChecks("2026-12-06")).find((c: any) => c.name.includes("waited")); assert.equal(late.ok, false); assert.match(late.detail, /CB-00001/);
// step 2: different person, slip required
await assert.rejects(CB.confirmDeposit({ id: s.id, slipNo: "  ", date: "2026-12-03", userId: m2 }), /slip number/);
await assert.rejects(CB.confirmDeposit({ id: s.id, slipNo: "S-1", date: "2026-12-03", userId: m1 }), /cannot confirm it/);
await assert.rejects(CB.confirmDeposit({ id: s.id, slipNo: "S-1", date: "2026-12-01", userId: m2 }), /before it was sent/);
await assert.rejects(CB.confirmDeposit({ id: s.id, slipNo: "S-1", date: "2026-12-03", userId: cash }), /right to confirm/);
await CB.confirmDeposit({ id: s.id, slipNo: "S-1", date: "2026-12-03", userId: m2 });
assert.equal(await bal("1030"), 0); assert.equal(await bal("1010"), 500_000); assert.equal(await bal("1000"), 300_000);
await assert.rejects(CB.confirmDeposit({ id: s.id, slipNo: "S-2", date: "2026-12-03", userId: m2 }), /already confirmed/);
// the owner may do both steps
const s2 = await CB.sendToBank({ amount: 50_000, date: "2026-12-04", userId: owner }); await CB.confirmDeposit({ id: s2.id, slipNo: "S-2", date: "2026-12-04", userId: owner });
// counted cash differs from the books: recorded as over/short, apart from the deposit
const s3 = await CB.sendToBank({ amount: 100_000, date: "2026-12-04", counted: 240_000, userId: m1 });
assert.equal(s3.overShort, -10_000); assert.equal(await bal("6950"), 10_000, "shortage expensed"); assert.equal(await bal("1000"), 140_000); assert.equal(await bal("1030"), 100_000);
// reverse an unconfirmed deposit
await CB.reverseTransfer(s3.id, "2026-12-05", "Sent by mistake", m1); assert.equal(await bal("1030"), 0); assert.equal(await bal("1000"), 240_000);
await assert.rejects(CB.reverseTransfer(s3.id, "2026-12-05", "again", m1), /already reversed/); await assert.rejects(CB.reverseTransfer(s2.id, "2026-12-05", " ", m1), /reason/);
// reverse a banked deposit: both journals
await CB.reverseTransfer(s2.id, "2026-12-05", "Slip was wrong", m1); assert.equal(await bal("1010"), 500_000); assert.equal(await bal("1000"), 290_000);
// withdrawal
await assert.rejects(CB.withdrawFromBank({ amount: 600_000, date: "2026-12-05", reference: "CHQ-1", userId: m1 }), /holds only/); await assert.rejects(CB.withdrawFromBank({ amount: 10_000, date: "2026-12-05", reference: " ", userId: m1 }), /reference/);
await CB.withdrawFromBank({ amount: 100_000, date: "2026-12-05", reference: "CHQ-1", userId: m1 }); assert.equal(await bal("1010"), 400_000); assert.equal(await bal("1000"), 390_000);
// the dashboard and the cash position report split the money by place and the parts add up
{ const f = await Dash.getDashboardFigures("2026-12-01", "2026-12-31"), t = f.parts;
  assert.deepEqual(t, { cash: 390_000, transit: 0, bank: 400_000, mobile: 0 }); assert.equal(f.cash, t.cash + t.transit + t.bank + t.mobile, "parts add up to Cash & bank"); assert.equal(f.cashOverLimit, false);
  const s4 = await CB.sendToBank({ amount: 40_000, date: "2026-12-05", userId: m1 }); const g = await Dash.getDashboardFigures("2026-12-01", "2026-12-31"); assert.equal(g.parts.transit, 40_000); assert.equal(g.cash, f.cash, "sending cash to the bank does not change the total");
  const rep = await L.getCashPosition("2026-11-30", "2026-12-31"); assert.equal(rep.closingParts.transit, 40_000); assert.equal(rep.closingParts.cash, 350_000); assert.equal(rep.openingParts.cash + rep.openingParts.bank, 0); assert.equal(rep.closing, g.cash);
  await CB.reverseTransfer(s4.id, "2026-12-05", "test only", m1); }
// list, checks, totals still agree
const rows = await CB.listTransfers("2026-12-05"); assert.equal(rows.length, 5); assert.equal(rows.filter((r: any) => r.status === "reversed").length, 3);
for (const c of await CB.cashBankChecks("2026-12-05")) assert.ok(c.ok, c.name + c.detail);
assert.equal((await sel("SELECT COALESCE(SUM(debit_tzs)-SUM(credit_tzs),0) x FROM journal_lines"))[0].x, 0, "books balance");
// settings and read-only
await CB.setTillLimit(null, owner); assert.equal(await CB.getTillLimit(), null); await CB.setFlagDays(5, owner); assert.equal(await CB.getFlagDays(), 5); await assert.rejects(CB.setFlagDays(0, owner), /1 to 60/);
await assert.rejects(CB.setTillLimit(1000, cash), /right to change/);
D.setViewOnly(true); try { await CB.getCashPosition(); await CB.listTransfers("2026-12-05"); await assert.rejects(CB.sendToBank({ amount: 1000, date: "2026-12-05" }), /./); } finally { D.setViewOnly(false); }
// presets and access
assert.ok(PM.canOpenPage({ role: "manager", perms: ["cashconfirm"] }, "cashbank")); assert.ok(!PM.canOpenPage({ role: "cashier", perms: ["sell"] }, "cashbank")); assert.ok(PM.canOpenPage({ role: "accountant", perms: ["viewall"] }, "cashbank"));
assert.ok(PM.JOB_ROLES.find((j: any) => j.key === "ap_accountant").perms.includes("cashconfirm") && !PM.JOB_ROLES.find((j: any) => j.key === "ap_accountant").perms.includes("cashsend"));
console.log("cashbank e2e passed");
