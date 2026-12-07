import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts");
const AU = await imp("auditPlusDb.ts"), AP = await imp("auditPlus.ts"), LC = await imp("locationDb.ts"), BT = await imp("batchDb.ts"), ST = await imp("stocktakeDb.ts"), Cmp = await imp("statementCompare.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await ST.initialiseStocktake(); await BT.initialiseBatches(); await LC.initialiseLocations(); await LC.initialiseLocations();
const d = await D.db();
const ownerId = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const rice = (await I.saveItem({ code: "RICE", name: "Rice 1kg", kind: "stock", unit: "kg", price: 3500, vat: "none", category: "Food" })).id;
const soap = (await I.saveItem({ code: "SOAP", name: "Soap", kind: "stock", unit: "pc", price: 2000, vat: "none", category: "Home" })).id;
const oil = (await I.saveItem({ code: "OIL", name: "Oil", kind: "stock", unit: "l", price: 6000, vat: "none", category: "Food" })).id;
await I.receiveStock({ date: "2026-10-01", paymentMethod: "cash", lines: [{ itemId: rice, qtyMilli: 100_000, lineTotal: 200_000 }, { itemId: soap, qtyMilli: 50_000, lineTotal: 50_000 }, { itemId: oil, qtyMilli: 20_000, lineTotal: 80_000 }], vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false });
await I.sellStock({ date: "2026-10-10", lines: [{ itemId: rice, qtyMilli: 10_000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } });
await I.sellStock({ date: "2026-11-10", lines: [{ itemId: rice, qtyMilli: 20_000 }, { itemId: soap, qtyMilli: 5_000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } });
const qty = async (id: number) => Number((await d.select("SELECT qty_milli q FROM items WHERE id=?", [id]))[0].q);
const val = async (id: number) => Number((await d.select("SELECT value_tzs v FROM items WHERE id=?", [id]))[0].v);
const invBalance = async () => Number((await d.select("SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.code='1200'"))[0].b);
assert.equal(await invBalance(), await val(rice) + await val(soap) + await val(oil), "books and stock agree before we start");

// ================= comparative statements on real ledger data =================
const nov = await L.getIncomeStatement("2026-11-01", "2026-11-30"), oct = await L.getIncomeStatement("2026-10-01", "2026-10-31");
const per = Cmp.comparisonPeriod("2026-11-01", "2026-11-30", "previous"); assert.deepEqual(per, { from: "2026-10-02", to: "2026-10-31" });
const ci = Cmp.compareIncome(nov, await L.getIncomeStatement(per.from, per.to));
assert.equal(ci.sections[0].current, nov.totalIncome); assert.equal(ci.net.current, nov.netProfit, "the comparison ties to the statement");
assert.equal(ci.net.current, ci.sections[0].current - ci.sections[1].current - ci.sections[2].current);
const bs = Cmp.compareBalance(await L.getBalanceSheet("2026-11-30"), await L.getBalanceSheet("2026-10-31"));
assert.ok(bs.balancedNow && bs.balancedBefore); assert.equal(bs.sections[0].current - bs.sections[1].current - bs.sections[2].current, 0, "assets = liabilities + equity at both dates"); assert.equal(bs.sections[0].previous - bs.sections[1].previous - bs.sections[2].previous, 0);

// ================= stock-taking =================
const id = await ST.startCount({ date: "2026-12-01", note: "Month end", blind: true }, ownerId);
await assert.rejects(ST.startCount({ date: "2026-12-01" }, ownerId), /already open/, "one open count per scope");
let c = await ST.getCount(id); assert.equal(c.lines.length, 3); assert.equal(c.summary.counted, 0);
const line = (n: string) => c.lines.find((l: any) => l.name === n);
// rice: books 70 kg, counted 68 (short 2); soap: books 45, counted 47 (over 2); oil: books 20, not counted
await ST.saveCounts(id, [{ lineId: line("Rice 1kg").lineId, countedMilli: 68_000 }, { lineId: line("Soap").lineId, countedMilli: 47_000 }]);
c = await ST.getCount(id); assert.deepEqual([c.summary.counted, c.summary.uncounted, c.summary.short, c.summary.over], [2, 1, 1, 1]);
const stockBefore = [await qty(rice), await qty(soap), await qty(oil)], ledgerBefore = await invBalance();
assert.deepEqual(stockBefore, [70_000, 45_000, 20_000]); // counting changed nothing
// a sale during the count: the difference is measured against the books NOW (rice 69 kg), so the count says short by 1, not 2
await I.sellStock({ date: "2026-12-01", lines: [{ itemId: rice, qtyMilli: 1_000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } });
c = await ST.getCount(id); assert.equal(c.lines.find((l: any) => l.name === "Rice 1kg").systemMilli, 69_000);
const invBefore = await invBalance(), riceVal = await val(rice);
const res = await ST.finaliseCount(id, "2026-12-01", ownerId);
assert.equal(res.posted, 2); assert.deepEqual(res.skipped, []);
assert.deepEqual([await qty(rice), await qty(soap), await qty(oil)], [68_000, 47_000, 20_000], "stock now equals the count; the uncounted item is untouched");
assert.equal(await invBalance(), await val(rice) + await val(soap) + await val(oil), "the ledger still agrees with stock after posting");
const lossValue = riceVal - await val(rice);
const done = await ST.getCount(id); assert.equal(done.head.status, "finalised");
assert.equal(done.postedLoss, lossValue, "posted loss is what the ledger moved"); assert.ok(done.postedGain > 0);
assert.equal(done.lines.find((l: any) => l.name === "Rice 1kg").systemMilli, 69_000, "the finished report remembers what the books said");
assert.equal((await d.select("SELECT COUNT(*) n FROM journal_entries WHERE source_type='stock_adjustment'"))[0].n, 2);
await assert.rejects(ST.saveCounts(id, [{ lineId: line("Oil").lineId, countedMilli: 1 }]), /closed/); await assert.rejects(ST.finaliseCount(id, "2026-12-01"), /already closed/);
// finishing twice never doubles the posting; recovery adopts an adjustment that was posted but not recorded
const id2 = await ST.startCount({ date: "2026-12-02", category: "Food" }, ownerId); const c2 = await ST.getCount(id2); assert.equal(c2.lines.length, 2, "category scope");
await ST.saveCounts(id2, [{ lineId: c2.lines.find((l: any) => l.name === "Oil").lineId, countedMilli: 19_000 }]);
const a = await I.adjustStock({ date: "2026-12-02", itemId: oil, qtyMilli: -1_000, reason: "count", note: `Stock count #${id2}` }); // simulates a crash after posting
await d.execute("UPDATE stock_count_lines SET adjusted_event_id=NULL WHERE count_id=?", [id2]);
const r2 = await ST.finaliseCount(id2, "2026-12-02", ownerId); assert.equal(r2.posted, 1); assert.equal(await qty(oil), 19_000, "oil adjusted once, not twice"); assert.equal((await ST.getCount(id2)).lines.find((l: any) => l.name === "Oil").adjustedEventId, a.eventId);
// cancel posts nothing; an uncounted-everything count cannot silently zero stock
const id3 = await ST.startCount({ date: "2026-12-03" }, ownerId); const before = await invBalance(); await ST.cancelCount(id3, ownerId); assert.equal(await invBalance(), before); await assert.rejects(ST.cancelCount(id3), /Only an open count/);
// found stock with no known cost is skipped, not invented
const ghost = (await I.saveItem({ code: "G", name: "Ghost", kind: "stock", unit: "pc", price: 100, vat: "none" })).id;
const id4 = await ST.startCount({ date: "2026-12-03" }, ownerId); const c4 = await ST.getCount(id4); await ST.saveCounts(id4, [{ lineId: c4.lines.find((l: any) => l.name === "Ghost").lineId, countedMilli: 5_000 }]);
const r4 = await ST.finaliseCount(id4, "2026-12-03", ownerId); assert.equal(r4.posted, 0); assert.match(r4.skipped[0], /no cost is known/); assert.equal(await qty(ghost), 0);
assert.equal(await invBalance(), await val(rice) + await val(soap) + await val(oil) + await val(ghost));
assert.ok((await d.select("SELECT COUNT(*) n FROM audit_log WHERE event_type='STOCKTAKE'"))[0].n >= 6);

// ================= batches and expiry =================
// oil: 19 l on hand (after the count). Two batches received: 10 l expiring 2026-11-20 (already past) and 20 l expiring 2027-06-01.
await assert.rejects(BT.addBatch({ itemId: oil, batchNo: "", expiry: null, receivedMilli: 1000, receivedOn: "2026-10-01" }), /batch or lot number/);
await assert.rejects(BT.addBatch({ itemId: oil, batchNo: "X", expiry: "2026-01-01", receivedMilli: 1000, receivedOn: "2026-10-01" }), /already expired/);
const b1 = await BT.addBatch({ itemId: oil, batchNo: "OIL-A", expiry: "2026-11-20", receivedMilli: 10_000, receivedOn: "2026-10-01" }, ownerId);
await BT.addBatch({ itemId: oil, batchNo: "OIL-B", expiry: "2027-06-01", receivedMilli: 20_000, receivedOn: "2026-10-01" }, ownerId);
await assert.rejects(BT.addBatch({ itemId: oil, batchNo: "oil-a", expiry: null, receivedMilli: 1000, receivedOn: "2026-10-01" }), /already recorded/);
const stockBeforeBatch = await qty(oil), ledgerBeforeBatch = await invBalance(); 
let rep = await BT.getExpiryReport("2026-12-03");
assert.equal(await qty(oil), stockBeforeBatch); assert.equal(await invBalance(), ledgerBeforeBatch, "recording batches changes nothing in stock or the ledger");
// 19 l on hand, FEFO: the 20 l batch OIL-B keeps 19 l; OIL-A (earliest expiry) is assumed sold, so it is not at risk
assert.deepEqual(rep.rows.map((r: any) => [r.batchNo, r.leftMilli, r.status]), [["OIL-B", 19_000, "ok"]]); assert.equal(rep.expiredValue, 0);
// 25 l more arrive without a batch record, then 22 l are sold -> 22 l left; FEFO puts them in OIL-B (20) and OIL-A (2) -> 2 l of expired stock
await I.receiveStock({ date: "2026-12-03", paymentMethod: "cash", lines: [{ itemId: oil, qtyMilli: 3_000, lineTotal: 12_000 }], vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false });
rep = await BT.getExpiryReport("2026-12-03"); assert.equal(await qty(oil), 22_000);
assert.deepEqual(rep.rows.map((r: any) => [r.batchNo, r.leftMilli, r.status]), [["OIL-A", 2_000, "expired"], ["OIL-B", 20_000, "ok"]]);
assert.equal(rep.expiredValue, Math.round(2 * (await val(oil)) / 22)); assert.ok(rep.unbatched.length === 0);
// write-off posts an ordinary adjustment; the expired part leaves stock and the ledger moves with it
const expired = rep.rows[0], invB = await invBalance(), valB = await val(oil);
await assert.rejects(BT.writeOffExpired(rep.rows[1], "2026-12-03"), /Only expired/);
const wo = await BT.writeOffExpired(expired, "2026-12-03");
assert.equal(await qty(oil), 20_000); assert.equal(await invBalance(), invB + wo.value, "the loss reached the ledger"); assert.ok(wo.value < 0); assert.equal(valB + wo.value, await val(oil));
rep = await BT.getExpiryReport("2026-12-03"); assert.deepEqual(rep.rows.map((r: any) => r.batchNo), ["OIL-B"]); assert.equal(rep.expiredValue, 0);
await assert.rejects(BT.writeOffExpired(expired, "2026-12-03"), /nothing left/);
await BT.voidBatch(b1, ownerId); await assert.rejects(BT.voidBatch(b1, ownerId), /not found/);
await assert.rejects(BT.setWarnDays(0), /1 to 365/); await BT.setWarnDays(45); assert.equal(await BT.getWarnDays(), 45);

// ================= multiple stock locations =================
{
  let locs = await LC.listLocations(); assert.equal(locs.length, 1); assert.ok(locs[0].isMain, "main store is seeded once, even if initialised twice");
  const main = locs[0].id, shop = await LC.addLocation("Shop"); const wh = await LC.addLocation("Warehouse");
  await assert.rejects(LC.addLocation("shop"), /already exists/); await assert.rejects(LC.addLocation(" "), /Enter a name/);
  const totals = async () => [await qty(rice), await qty(soap), await qty(oil)], t0 = await totals(), led0 = await invBalance(), val0 = await val(rice);
  const tr = await LC.transferStock({ date: "2026-12-03", fromId: main, toId: shop, lines: [{ itemId: rice, qtyMilli: 20_000 }, { itemId: soap, qtyMilli: 10_000 }] }, ownerId);
  assert.match(tr.ref, /^TRF-/); assert.deepEqual(await totals(), t0, "a transfer never changes the item totals"); assert.equal(await invBalance(), led0, "nor the ledger"); assert.equal(await val(rice), val0);
  let rep = await LC.getLocationReport(); const rs = rep.split.find((s: any) => s.name === "Rice 1kg");
  assert.equal(rs.totalMilli, 68_000); assert.equal(rs.byLocation[main], 48_000); assert.equal(rs.byLocation[shop], 20_000);
  await assert.rejects(LC.transferStock({ date: "2026-12-03", fromId: main, toId: shop, lines: [{ itemId: rice, qtyMilli: 50_000 }] }), /only|enough|Not enough|short/i);
  await assert.rejects(LC.transferStock({ date: "2026-12-03", fromId: main, toId: main, lines: [{ itemId: rice, qtyMilli: 1_000 }] }));
  assert.deepEqual(await totals(), t0, "a refused transfer changes nothing");
  await LC.transferStock({ date: "2026-12-03", fromId: shop, toId: wh, lines: [{ itemId: rice, qtyMilli: 5_000 }] }, ownerId);
  await assert.rejects(LC.closeLocation(wh), /still holds stock/); await assert.rejects(LC.closeLocation(main), /main store/);
  // sales draw down the item total; if more is sold than the main store holds, the report says so instead of hiding it
  await I.sellStock({ date: "2026-12-03", lines: [{ itemId: rice, qtyMilli: 60_000 }], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } });
  rep = await LC.getLocationReport(); assert.ok(rep.short.some((s: any) => s.name === "Rice 1kg"), "main store is short after the sale"); assert.equal(await qty(rice), 8_000);
  assert.equal(await invBalance(), await val(rice) + await val(soap) + await val(oil), "ledger agrees with stock throughout");
  const list = await LC.listTransfers(); await LC.voidTransfer(list[0].id, ownerId); // wh -> shop back
  await assert.rejects(LC.voidTransfer(list[0].id), /already undone/);
  await LC.transferStock({ date: "2026-12-03", fromId: shop, toId: wh, lines: [{ itemId: rice, qtyMilli: 15_000 }] }, ownerId);
  await assert.rejects(LC.voidTransfer(list[1].id), /Cannot undo/, "cannot undo once the stock has moved on");
  await LC.transferStock({ date: "2026-12-03", fromId: wh, toId: main, lines: [{ itemId: rice, qtyMilli: 15_000 }] }, ownerId);
  await LC.transferStock({ date: "2026-12-03", fromId: shop, toId: main, lines: [{ itemId: soap, qtyMilli: 10_000 }, { itemId: rice, qtyMilli: 5_000 }] }, ownerId);
  await LC.closeLocation(wh); await LC.closeLocation(shop);
  assert.equal((await LC.listLocations()).length, 1);
  assert.ok((await d.select("SELECT COUNT(*) n FROM audit_log WHERE event_type='TRANSFER'"))[0].n >= 4);
}

// ================= advanced audit reports =================
{
  const today = String((await d.select("SELECT date('now','localtime') t"))[0].t);
  await Pos.recordAction(d, { kind: "void", userId: ownerId, amount: 250_000, reason: "Wrong item" }); await Pos.recordAction(d, { kind: "refund", userId: ownerId, approverId: ownerId, amount: 3_000, reason: "Damaged" });
  await Pos.recordAction(d, { kind: "login_failed", userId: ownerId, reason: "Wrong password" }); await Pos.recordAction(d, { kind: "login", userId: ownerId });
  const tables = ["pos_actions", "audit_log", "journal_entries", "items"], count = async () => Promise.all(tables.map(async t => Number((await d.select(`SELECT COUNT(*) n FROM ${t}`))[0].n)));
  const before = await count();
  const r = await AU.loadAuditEvents(today, today);
  assert.deepEqual(await count(), before, "reading the audit report writes nothing");
  assert.ok(r.events.some((e: any) => e.kind === "void" && e.amount === 250_000 && e.user === "Owner"), "till actions carry the user name");
  assert.ok(r.events.some((e: any) => e.kind === "TRANSFER" && e.area === "Stock"), "accounting events from audit_log are included");
  assert.ok(r.events.some((e: any) => e.kind === "STOCKTAKE" && e.user === "Owner"), "the user is read from the event details");
  assert.ok(!r.events.some((e: any) => e.kind === "login" || e.kind === "sale"), "routine sign-ins and sales are left out");
  assert.ok(r.events.every((e: any, i: number, a: any[]) => i === 0 || a[i - 1].at >= e.at), "newest first");
  const ex = AP.findExceptions(r.events); assert.ok(ex.some((x: any) => x.rule === "large_reversal"));
  assert.ok(AP.summariseByUser(r.events).find((u: any) => u.userId === ownerId).voidTotal === 250_000);
  assert.equal((await AU.loadAuditEvents("2000-01-01", "2000-01-02")).events.length, 0);
  await assert.rejects(AU.loadAuditEvents("2026-12-05", "2026-12-01"), /after the end/); await assert.rejects(AU.loadAuditEvents("x", "y"), /valid dates/);
  // and under the view-only guard (the accountant), which rejects every write
  D.setViewOnly(true); try { assert.ok((await AU.loadAuditEvents(today, today)).events.length > 0); } finally { D.setViewOnly(false); }
}
console.log("advanced e2e passed");
