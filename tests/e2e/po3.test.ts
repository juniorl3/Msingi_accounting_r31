import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), PU = await imp("purchasingDb.ts"), PM = await imp("permissions.ts"), LC = await imp("locationDb.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await PU.initialisePurchasing();
const d = await D.db(); const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
const owner = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const sup = await P.createParty("supplier", { name: "ABC Wholesale" });
const rice = (await I.saveItem({ code: "RIC", name: "Rice 1kg", kind: "stock", unit: "kg", price: 3000, vat: "none" })).id;
const wh = await LC.addLocation("Kariakoo warehouse");
const vat = { vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false };
const find = async (id: number) => (await PU.listPurchaseOrders("2026-12-04")).find((x: any) => x.id === id);
const locQty = async (loc: number) => Number((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_location_qty WHERE location_id=? AND item_id=?", [loc, rice]))[0].q);
const total = async () => Number((await sel("SELECT qty_milli q FROM items WHERE id=?", [rice]))[0].q);

// ---- warehouse on the order, received into it ----
const po = await PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-12-01", expectedDate: "2026-12-06", lines: [{ itemId: rice, qtyMilli: 100_000, unitCost: 2000 }], userId: owner, locationId: wh });
let v = await find(po.id); assert.equal(v.locationId, wh); assert.equal(v.locationName, "Kariakoo warehouse");
const plain = await PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-12-01", expectedDate: "2026-12-06", lines: [{ itemId: rice, qtyMilli: 1_000, unitCost: 2000 }], userId: owner });
v = await find(plain.id); assert.equal(v.locationId, null); assert.equal(v.locationName, "Main store");
await assert.rejects(PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-12-01", expectedDate: "2026-12-06", lines: [{ itemId: rice, qtyMilli: 1_000, unitCost: 2000 }], userId: owner, locationId: 9999 }), /active warehouse/);
const g = await PU.receiveGoods({ poId: po.id, date: "2026-12-05", dueDate: "2027-01-05", ...vat, userId: owner, lines: [{ poLineId: (await find(po.id)).lines[0].id, itemId: rice, qtyMilli: 60_000, lineTotal: 120_000 }] });
assert.equal(await total(), 60_000); assert.equal(await locQty(wh), 60_000, "goods land in the order's warehouse");
let rep = await LC.getLocationReport(); const s = rep.split.find((x: any) => x.name === "Rice 1kg"); assert.ok(s, "split exists");
assert.equal(Number((await sel("SELECT location_id l FROM goods_receipts WHERE id=?", [g.id]))[0].l), wh);
// receive the rest into the main store instead (explicit choice overrides the order)
await PU.receiveGoods({ poId: po.id, date: "2026-12-05", dueDate: "2027-01-05", ...vat, userId: owner, locationId: null, lines: [{ poLineId: (await find(po.id)).lines[0].id, itemId: rice, qtyMilli: 40_000, lineTotal: 80_000 }] });
assert.equal(await total(), 100_000); assert.equal(await locQty(wh), 60_000, "main store receipts do not touch the warehouse");
// reversing the first delivery takes it back out of the warehouse
const ev = Number((await sel("SELECT event_id e FROM goods_receipts WHERE id=?", [g.id]))[0].e);
await I.voidStockEvent(ev, "2026-12-06", "Wrong goods", { userId: owner });
assert.equal(await locQty(wh), 0); assert.equal(await total(), 40_000);

// ---- payments appear in the order's history ----
const bill = Number((await sel("SELECT bill_id b FROM goods_receipts WHERE po_id=? AND bill_id IS NOT NULL ORDER BY id DESC LIMIT 1", [po.id]))[0].b);
await P.recordPayment({ documentId: bill, payDate: "2026-12-07", amountTzs: 30_000, accountCode: "1000", reference: "CHQ-1" });
const txt = (await PU.getPoTrail(po.id)).map((x: any) => x.text).join(" | ");
assert.match(txt, /Paid .*30,000.*CHQ-1/); assert.match(txt, /Goods received/);

// ---- the view-only stock right ----
const sv = await U.createUser({ name: "Stan Viewer", username: "stan", role: "cashier", secret: "stan-pass-1", perms: ["stockview"] }, owner);
const row = (await sel("SELECT role,perms FROM users WHERE id=?", [sv]))[0], u = { role: row.role, perms: PM.parsePerms(row.perms) };
assert.ok(PM.canOpenPage(u, "stocklevels")); assert.ok(!PM.canOpenPage(u, "stock") && !PM.canOpenPage(u, "items") && !PM.canOpenPage(u, "stocktake"), "can look at levels but not the editing pages");
for (const k of ["requester", "approver", "procurement", "storekeeper"]) assert.ok(PM.JOB_ROLES.find((j: any) => j.key === k).perms.includes("stockview"), k);
assert.ok(PM.canOpenPage({ role: "accountant", perms: ["viewall"] }, "stocklevels"));
console.log("po3 e2e passed");

// ---- r29: direct "Receive stock" into a chosen location ----
{
  const base = await total(), whBefore = await locQty(wh);
  const r = await I.receiveStock({ date: "2026-12-06", paymentMethod: "Cash", reference: "direct", ...vat, locationId: wh, lines: [{ itemId: rice, qtyMilli: 10_000, lineTotal: 20_000 }] });
  assert.equal(await total(), base + 10_000); assert.equal(await locQty(wh), whBefore + 10_000, "direct receipt lands in the chosen location");
  const mainR = await I.receiveStock({ date: "2026-12-06", paymentMethod: "Cash", ...vat, lines: [{ itemId: rice, qtyMilli: 5_000, lineTotal: 10_000 }] });
  assert.equal(await locQty(wh), whBefore + 10_000, "no location = main store, other locations unchanged");
  await assert.rejects(I.receiveStock({ date: "2026-12-06", paymentMethod: "Cash", ...vat, locationId: 99999, lines: [{ itemId: rice, qtyMilli: 1_000, lineTotal: 2_000 }] }), /location/i);
  assert.equal(await total(), base + 15_000, "a rejected receipt changes nothing");
  await I.voidStockEvent(r.eventId, "2026-12-06", "wrong place", { userId: owner });
  assert.equal(await locQty(wh), whBefore, "reversing takes it back out of that location"); assert.equal(await total(), base + 5_000);
  await I.voidStockEvent(mainR.eventId, "2026-12-06", "undo", { userId: owner }); assert.equal(await total(), base);
}
console.log("direct receive location tests passed");

// ---- r30: opening stock and import into locations ----
{
  const mk = async (code: string) => (await I.saveItem({ code, name: code, kind: "stock", unit: "piece", price: 1000, vat: "none" })).id;
  const qty = async (loc: number, id: number) => Number((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_location_qty WHERE location_id=? AND item_id=?", [loc, id]))[0].q);
  const tot = async (id: number) => Number((await sel("SELECT qty_milli q FROM items WHERE id=?", [id]))[0].q);
  // single item opening stock into the warehouse
  const a = await mk("OPEN-A"); const o = await I.openingStock({ date: "2026-12-06", postToLedger: true, lines: [{ itemId: a, qtyMilli: 7_000, unitCost: 100, locationId: wh }] });
  assert.equal(await tot(a), 7_000); assert.equal(await qty(wh, a), 7_000);
  await I.voidStockEvent(o.eventId, "2026-12-06", "oops", { userId: owner }); assert.equal(await qty(wh, a), 0); assert.equal(await tot(a), 0);
  // import: default location + per-row override by name; blank row falls to the default; unknown name rejects everything
  const row = (code: string, q: number, location: string, line: number) => ({ line, code, barcode: "", name: code, category: "", kind: "stock", unit: "piece", price: 1000, priceIncludesVat: true, vat: "none", reorderMilli: 0, openingMilli: q, openingUnitCost: 100, location });
  await assert.rejects(I.importItems([row("IMP-1", 1_000, "", 2), row("IMP-2", 1_000, "Nowhere", 3)], { date: "2026-12-06", postToLedger: true }), /Row 3.*Nowhere/);
  assert.equal((await sel("SELECT COUNT(*) n FROM items WHERE code LIKE 'IMP-%'"))[0].n, 0, "a bad location name saves nothing");
  const r = await I.importItems([row("IMP-1", 3_000, "", 2), row("IMP-2", 4_000, " kariakoo  WAREHOUSE ", 3), row("IMP-3", 5_000, "Main store", 4)], { date: "2026-12-06", postToLedger: true, locationId: wh });
  const id = async (c: string) => Number((await sel("SELECT id FROM items WHERE code=?", [c]))[0].id);
  assert.equal(await qty(wh, await id("IMP-1")), 3_000, "blank row uses the default location");
  assert.equal(await qty(wh, await id("IMP-2")), 4_000, "name match ignores case and spaces");
  assert.equal(await qty(wh, await id("IMP-3")), 0, "the main store holds the rest, so it needs no rows"); assert.equal(await tot(await id("IMP-3")), 5_000);
  assert.equal(r.opening, 3);
}
console.log("opening and import location tests passed");

// ---- r31: adjustments, stock-takes and Insights by location ----
{
  const ST = await imp("stocktakeDb.ts"), Int = await imp("intelligenceDb.ts"), Ins = await imp("insightsDb.ts"), Emp = await imp("employeeDb.ts"), IS = await imp("intelSettings.ts");
  await ST.initialiseStocktake(); await Ins.initialiseInsights(); await Emp.initialiseEmployees();
  const mk = async (code: string, reorder = 0) => (await I.saveItem({ code, name: code, kind: "stock", unit: "piece", price: 1000, vat: "none", reorderMilli: reorder })).id;
  const qtyAt = async (loc: number, id: number) => Number((await sel("SELECT COALESCE(SUM(qty_milli),0) q FROM stock_location_qty WHERE location_id=? AND item_id=?", [loc, id]))[0].q);
  const tot = async (id: number) => Number((await sel("SELECT qty_milli q FROM items WHERE id=?", [id]))[0].q);
  const mainId = Number((await sel("SELECT id FROM stock_locations WHERE is_main=1"))[0].id);
  const x = await mk("R31-X", 10_000);
  await I.openingStock({ date: "2026-12-06", postToLedger: true, lines: [{ itemId: x, qtyMilli: 50_000, unitCost: 100 }] }); // 50 in the main store
  await LC.transferStock({ date: "2026-12-06", fromId: mainId, toId: wh, lines: [{ itemId: x, qtyMilli: 45_000 }] }, owner);   // main 5, warehouse 45
  // manual adjustment at a location
  const a1 = await I.adjustStock({ date: "2026-12-06", itemId: x, qtyMilli: -4_000, reason: "wastage", locationId: wh }); assert.equal(await qtyAt(wh, x), 41_000); assert.equal(await tot(x), 46_000);
  await assert.rejects(I.adjustStock({ date: "2026-12-06", itemId: x, qtyMilli: -6_000, reason: "wastage", locationId: mainId }), /main store only holds/i);
  await assert.rejects(I.adjustStock({ date: "2026-12-06", itemId: x, qtyMilli: -99_000, reason: "wastage", locationId: wh }), /only holds|Not enough/i); assert.equal(await tot(x), 46_000);
  await I.voidStockEvent(a1.eventId, "2026-12-06", "undo", { userId: owner }); assert.equal(await qtyAt(wh, x), 45_000, "reversing an adjustment puts the location back");
  // Insights: main store (5) is at/below its warning level (10) while the warehouse holds 45 -> a transfer tip, not a purchase
  const rep = await Int.getIntelligence("2026-12-06");
  const tip = rep.recommendations.find((r: any) => /R31-X/.test(r.title) && /Move/.test(r.action)); assert.ok(tip, "transfer recommendation exists"); assert.match(tip.title, /Kariakoo warehouse has 45/); assert.match(tip.action, /nothing needs to be bought/);
  // stock-take of the warehouse only: system quantity is the warehouse's, the difference lands there
  const cid = await ST.startCount({ date: "2026-12-06" , locationId: wh }, owner);
  let c = await ST.getCount(cid); const line = c.lines.find((l: any) => l.itemId === x); assert.equal(line.systemMilli, 45_000, "system figure is what the warehouse holds");
  await assert.rejects(ST.startCount({ date: "2026-12-06", locationId: wh }, owner), /already open/);
  await ST.saveCounts(cid, c.lines.map((l: any) => ({ lineId: l.lineId, countedMilli: l.itemId === x ? 43_000 : l.systemMilli })));
  const fin = await ST.finaliseCount(cid, "2026-12-06", owner); assert.ok(fin.posted >= 1);
  assert.equal(await qtyAt(wh, x), 43_000, "the count difference is applied at the counted location"); assert.equal(await tot(x), 48_000); assert.equal(await tot(x) - await qtyAt(wh, x), 5_000, "the main store is untouched");
  c = await ST.getCount(cid); assert.equal(c.head.location_name, "Kariakoo warehouse"); assert.equal(c.lines.find((l: any) => l.itemId === x).systemMilli, 45_000, "finished count still shows what the books said");
  // stock-take of the main store: it holds total - others
  const mid = await ST.startCount({ date: "2026-12-06", locationId: mainId }, owner); c = await ST.getCount(mid);
  assert.equal(c.lines.find((l: any) => l.itemId === x).systemMilli, 5_000);
}
console.log("location adjust / stock-take / insights tests passed");
