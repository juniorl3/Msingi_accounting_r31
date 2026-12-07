process.env.MSINGI_STUB_FILE = "1";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const { initialise } = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), F = await imp("fiscalDb.ts"), S = await imp("fiscalService.ts"), C = await imp("fiscalCore.ts"), R = await imp("receipt.ts"), D = await imp("db.ts");
await initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await F.initialiseFiscal(); await S.initialiseFiscalProvider();
const d = await D.db();
await d.execute("INSERT INTO users(name,role,perms,username,pin_salt,pin_hash) VALUES('Owner','owner','[]','owner','x','x')");
const rice = (await I.saveItem({ code: "RICE", name: "Rice 1kg", kind: "service", unit: "kg", price: 3500, vat: "none" })).id;
await F.setFiscalMode("record", 1);
const mk = async () => (await I.sellStock({ date: "2026-10-20", lines: [{ itemId: rice, qtyMilli: 2000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: 1 } })).eventId as number;

const g = globalThis as any;
const issued = new Set<string>(); let mode = "ok";
const ok = (ref: string) => ({ kind: "accepted", receiptNo: "R-" + ref, verificationCode: "VC" + ref.slice(-3), verificationUrl: "https://verify.example/" + ref, fiscalTimestamp: "2026-10-20 10:00:00" });
let submits = 0;
const prov: any = { id: "digitax", testConnection: async () => ({ ok: true, message: "" }),
  async submit(s: any) { if (mode === "down") throw new Error("offline"); submits++; if (mode === "timeout") { issued.add(s.reference); throw new Error("timeout"); } if (mode === "reject") return { kind: "rejected", reason: "Bad TIN" }; issued.add(s.reference); return ok(s.reference); },
  async query(ref: string) { if (mode === "down") throw new Error("offline"); return issued.has(ref) ? ok(ref) : { kind: "not_found" }; } };
await S.saveFiscalConfig({ provider: "digitax", environment: "sandbox", businessName: "GTN", tin: "123-456-789", vrn: "", vfdSerial: "SN1", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 }, { none: "E" }, 1);

// ---- reconciliation ----
const fiscalised = await mk(); await S.enqueueFiscalSale(fiscalised, 1); await S.submitFiscalSale(fiscalised, prov, 1);
const lost = await mk(); await S.enqueueFiscalSale(lost, 1); mode = "timeout"; await S.submitFiscalSale(lost, prov, 1); // provider accepted, answer lost
const forgotten = await mk();                          // sold, never queued
const refused = await mk(); await S.enqueueFiscalSale(refused, 1); mode = "reject"; await S.submitFiscalSale(refused, prov, 1);
const voided = await mk(); await S.enqueueFiscalSale(voided, 1); mode = "ok"; await S.submitFiscalSale(voided, prov, 1);
await I.voidStockEvent(voided, "2026-10-20", "customer cancelled", { userId: 1 });
let pre = await S.reconciliationIssues(); const kinds = (r: any) => Object.fromEntries(r.issues.map((i: any) => [i.eventId, i.kind]));
assert.equal(kinds(pre)[forgotten], "missing_record"); assert.equal(kinds(pre)[refused], "rejected"); assert.equal(kinds(pre)[voided], "voided_but_fiscalised");
assert.equal(kinds(pre)[fiscalised], undefined, "a clean fiscalised sale is not an issue");
mode = "down"; // provider unreachable: reconcile must not change anything it cannot confirm
let rep = await S.reconcileFiscal(prov, 1);
assert.equal(rep.nowFiscalised, 0); assert.equal(rep.queuedMissing, 1, "the forgotten sale is queued even when offline");
const stillUnknown = (await S.listFiscalTransactions()).find((t: any) => t.eventId === lost); assert.equal(stillUnknown.status, "unknown");
mode = "ok"; const subBefore = submits;
rep = await S.reconcileFiscal(prov, 1);
const st = (id: number) => (S.listFiscalTransactions() as Promise<any[]>).then(a => a.find(t => t.eventId === id).status);
assert.equal(await st(lost), "fiscalized", "found by asking the provider about the original reference");
assert.equal(await st(forgotten), "fiscalized");
assert.equal(submits, subBefore + 1, "only the forgotten sale was sent; the lost one was found, not resent");
assert.equal(await st(refused), "rejected", "rejected sales are never auto-resent");
assert.deepEqual(rep.issues.map((i: any) => i.kind).sort(), ["rejected", "voided_but_fiscalised"]);
assert.ok((await S.fiscalAuditLog()).some((a: any) => a.event === "RECONCILED"));
assert.equal((await S.reconcileFiscal(prov, 1)).nowFiscalised, 0, "running it again changes nothing");
assert.equal(submits, subBefore + 1);
// stuck detection uses the configured age
const later = new Date(Date.now() + 49 * 3600_000); mode = "down";
await d.execute("SELECT 1");
const eStuck = await mk(); await S.enqueueFiscalSale(eStuck, 1);
assert.equal(kinds(await S.reconciliationIssues(later))[eStuck], "stuck"); assert.equal(kinds(await S.reconciliationIssues())[eStuck], undefined);

// ---- backup: a consistent copy keeps data AND the append-only protections ----
const stub = g.__stubState, FILE = g.__stubFile, BK = FILE + ".backup";
rmSync(BK, { force: true }); await d.execute(`VACUUM INTO '${BK.replace(/'/g, "''")}'`);
const bk = new DatabaseSync(BK);
assert.equal((bk.prepare("PRAGMA integrity_check").get() as any).integrity_check, "ok");
assert.equal((bk.prepare("SELECT COUNT(*) n FROM fiscal_receipts").get() as any).n, 4);
assert.throws(() => bk.exec("DELETE FROM fiscal_receipts"), /cannot be deleted/, "the backup is still append-only");
assert.throws(() => bk.exec("DELETE FROM fiscal_audit_logs"), /cannot be deleted/);
assert.equal((bk.prepare("PRAGMA foreign_key_check").all() as any[]).length, 0);
bk.close();

// ---- restore: sales made after the backup disappear, everything before it is back and still reconciles ----
const afterBackup = await mk(); await S.enqueueFiscalSale(afterBackup, 1);
const receiptsNow = (await d.select("SELECT COUNT(*) n FROM fiscal_transactions"))[0].n;
stub.conn.close(); stub.conn = null; for (const e of ["", "-wal", "-shm"]) rmSync(FILE + e, { force: true }); copyFileSync(BK, FILE); // what Msingi does on the next start
const d2 = await D.db();
assert.equal((await d2.select("SELECT COUNT(*) n FROM fiscal_transactions"))[0].n, receiptsNow - 1, "the sale after the backup is gone");
assert.equal((await d2.select("PRAGMA integrity_check"))[0].integrity_check, "ok");
assert.equal((await S.getFiscalReceipt(lost)).receiptNo, "R-" + C.fiscalReference(lost), "restored receipts reprint with the ORIGINAL details");
await assert.rejects(d2.execute("DELETE FROM fiscal_receipts"), /cannot be deleted/);
mode = "ok"; const rep2 = await S.reconcileFiscal(prov, 1);
assert.ok(rep2.issues.some((i: any) => i.kind === "rejected"), "reconcile works on a restored database");

// ---- upgrade: a database made by the earlier foundation build gains the new columns and keeps its data ----
const rejRef = (await d2.select("SELECT reference FROM fiscal_transactions WHERE event_id=?", [refused]))[0].reference;
for (const c of ["offline_policy", "offline_approved", "max_pending_hours"]) await d2.execute(`ALTER TABLE fiscal_providers DROP COLUMN ${c}`).catch(() => {});
await d2.execute("DROP TRIGGER IF EXISTS fiscal_tx_final");
await d2.execute("ALTER TABLE fiscal_transactions DROP COLUMN revision");
await S.initialiseFiscalProvider();
const cols = (t: string) => d2.select(`SELECT name FROM pragma_table_info('${t}')`).then((r: any[]) => r.map(x => x.name));
assert.ok((await cols("fiscal_transactions")).includes("revision")); assert.ok((await cols("fiscal_providers")).includes("offline_policy"));
assert.equal((await d2.select("SELECT reference FROM fiscal_transactions WHERE event_id=?", [refused]))[0].reference, rejRef, "upgrade keeps references");
assert.equal((await S.getFiscalConfig()).tin, "123-456-789", "upgrade keeps settings");
await assert.rejects(d2.execute("UPDATE fiscal_transactions SET status='unknown' WHERE event_id=?", [lost]), /cannot change status/, "protections are restored by the upgrade");
await S.initialiseFiscalProvider(); // running the upgrade twice is harmless
console.log("recovery e2e passed");
