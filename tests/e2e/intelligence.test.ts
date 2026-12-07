import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const Dash = await imp("dashboardDb.ts"), Ins = await imp("insightsDb.ts"), Emp = await imp("employeeDb.ts");
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), Perm = await imp("permissions.ts");

await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await Ins.initialiseInsights(); await Emp.initialiseEmployees();

const Int = await imp("intelligenceDb.ts"), IS = await imp("intelSettings.ts"); const d = await D.db();
const ownerId = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
D.setViewOnly(false);
const addDays = (iso: string, n: number) => new Date((Date.parse(iso) / 86400000 + n) * 86400000).toISOString().slice(0, 10);
const TODAY = "2026-12-01";
const rice = (await I.saveItem({ code: "RICE", name: "Rice 1kg", kind: "stock", unit: "kg", price: 3500, vat: "none" })).id;
const salt = (await I.saveItem({ code: "SALT", name: "Salt", kind: "stock", unit: "kg", price: 1000, vat: "none" })).id;
const tin = (await I.saveItem({ code: "TIN", name: "Old tin", kind: "stock", unit: "piece", price: 5000, vat: "none" })).id;
await I.receiveStock({ date: addDays(TODAY, -75), paymentMethod: "cash", lines: [{ itemId: rice, qtyMilli: 200_000, lineTotal: 400_000 }, { itemId: salt, qtyMilli: 500_000, lineTotal: 250_000 }, { itemId: tin, qtyMilli: 40_000, lineTotal: 40_000 }], vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false });
for (let k = 70; k >= 1; k--) { const date = addDays(TODAY, -k); await I.sellStock({ date, lines: [{ itemId: rice, qtyMilli: 2800 }, ...(k % 10 === 0 ? [{ itemId: salt, qtyMilli: 1000 }] : [])], vat: { registered: false, rate: 18 }, paymentMethod: "cash", actor: { userId: ownerId } }); }

// run everything with the database locked read-only: if any intelligence code tried to write, it would throw
const tables = ["journal_entries", "journal_lines", "stock_events", "items", "documents", "audit_log", "settings"];
const counts = async () => Object.fromEntries(await Promise.all(tables.map(async t => [t, (await d.select(`SELECT COUNT(*) n FROM ${t}`))[0].n])));
const before = await counts(), qtyBefore = JSON.stringify(await d.select("SELECT id,qty_milli,value_tzs FROM items ORDER BY id"));
D.setViewOnly(true);
const r = await Int.getIntelligence(TODAY);
const r2 = await Int.getIntelligence(TODAY);
D.setViewOnly(false);
assert.deepEqual(await counts(), before, "intelligence wrote nothing"); assert.equal(JSON.stringify(await d.select("SELECT id,qty_milli,value_tzs FROM items ORDER BY id")), qtyBefore);
assert.deepEqual(r, r2, "same books, same answer");

// the books say: rice sells 2.8 kg a day, 200 - 196 = 4 kg left -> order now; the tin never sold -> slow; salt is fine
const line = (id: number) => r.replenish.find((l: any) => l.itemId === id);
assert.equal(line(rice).priority, "order_now"); assert.equal(line(rice).perDayMilli, Math.round(2800 * 59 / 60), "59 days of sales fall inside the 60-day window"); assert.equal(line(rice).onHandMilli, 4000);
assert.equal(line(rice).suggestMilli, Math.round(2800 * 59 / 60 * 24) - 4000);
assert.equal(line(tin).priority, "slow"); assert.notEqual(line(salt).priority, "order_now");
assert.ok(r.recommendations.some((x: any) => x.area === "stock" && /Rice/.test(x.title) && x.severity === "high"));
assert.ok(r.recommendations.some((x: any) => /Do not reorder/.test(x.action) && /Old tin/.test(x.title)));
assert.ok(r.sales && r.salesWeeks.length >= 6 && r.sales.weeks.length === 4, "weekly sales history built from the ledger");
assert.ok(r.sales.weeks.every((w: any) => w.expected > 0 && w.low <= w.expected && w.expected <= w.high));
assert.equal(r.cash.base.weeks.length, 13); assert.ok(r.cash.cautious.endingCash <= r.cash.base.endingCash);
assert.match(r.note, /never posts/);
for (let i = 1; i < r.recommendations.length; i++) assert.ok({ high: 0, medium: 1, low: 2 }[r.recommendations[i - 1].severity] <= { high: 0, medium: 1, low: 2 }[r.recommendations[i].severity]);

// ---- settings: saved per business, validated, blocked for a view-only account ----
assert.deepEqual(await IS.getReplenishSettings(), { leadDays: 7, safetyDays: 3, coverDays: 14, windowDays: 60 });
await assert.rejects(IS.saveReplenishSettings({ leadDays: -2, safetyDays: 3, coverDays: 14, windowDays: 60 }), /Delivery time/);
await IS.saveReplenishSettings({ leadDays: 14, safetyDays: 5, coverDays: 21, windowDays: 90 });
assert.deepEqual(await IS.getReplenishSettings(), { leadDays: 14, safetyDays: 5, coverDays: 21, windowDays: 90 });
const r3 = await Int.getIntelligence(TODAY); assert.equal(r3.settings.leadDays, 14);
const rl = r3.replenish.find((l: any) => l.itemId === rice); assert.equal(rl.suggestMilli, Math.max(0, Math.round(2800 * 70 / 90 * (14 + 5 + 21)) - 4000), "suggestion follows the new settings");
D.setViewOnly(true); await assert.rejects(IS.saveReplenishSettings({ leadDays: 1, safetyDays: 1, coverDays: 1, windowDays: 30 }), /view-only|read-only|cannot/i); D.setViewOnly(false);
assert.equal((await IS.getReplenishSettings()).leadDays, 14, "the view-only account could not change it");

// ---- returns are not demand ----
await IS.saveReplenishSettings({ leadDays: 7, safetyDays: 3, coverDays: 14, windowDays: 60 });
const saleEv = (await d.select("SELECT e.id FROM stock_events e WHERE e.kind='sale' AND e.event_date=? ", [addDays(TODAY, -5)]))[0].id;
const lineId = (await d.select("SELECT id FROM sale_lines WHERE event_id=? AND item_id=?", [saleEv, rice]))[0].id;
const perDayBefore = (await Int.getIntelligence(TODAY)).replenish.find((l: any) => l.itemId === rice).perDayMilli;
await I.refundSale({ eventId: saleEv, date: addDays(TODAY, -4), paymentMethod: "Cash", reason: "customer returned", lines: [{ lineId, qtyMilli: 2800 }], actor: { userId: ownerId } });
const rAfter = (await Int.getIntelligence(TODAY)).replenish.find((l: any) => l.itemId === rice);
assert.equal(rAfter.perDayMilli, Math.round((2800 * 59 - 2800) / 60), "a returned day's rice no longer counts as demand"); assert.ok(rAfter.perDayMilli < perDayBefore); assert.equal(rAfter.onHandMilli, 4000 + 2800, "and it is back on the shelf");
console.log("intelligence e2e passed");
