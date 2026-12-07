import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), PU = await imp("purchasingDb.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await PU.initialisePurchasing(); await PU.initialisePurchasing();
const d = await D.db(); const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
const owner = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const mgr = await U.createUser({ name: "Mary Manager", username: "mary", role: "manager", secret: "mary-pass" }, owner);   // default manager: purchasing + approve, no receiving
const mgr2 = await U.createUser({ name: "Mike Manager", username: "mike", role: "manager", secret: "mike-pass" }, owner);
const keeper = await U.createUser({ name: "Sam Storekeeper", username: "sam", role: "cashier", secret: "sam-pass", perms: ["stock", "receiving"] }, owner);
const acct = await U.createUser({ name: "Anna Accountant", username: "anna", role: "accountant", secret: "anna-pass" }, owner);
const sup = await P.createParty("supplier", { name: "ABC Wholesale" });
const sugar = (await I.saveItem({ code: "SUG", name: "Sugar 1kg", kind: "stock", unit: "kg", price: 3000, vat: "none" })).id;
const rice = (await I.saveItem({ code: "RIC", name: "Rice", kind: "stock", unit: "kg", price: 3000, vat: "none" })).id;
const qty = async (id: number) => Number((await sel("SELECT qty_milli q FROM items WHERE id=?", [id]))[0].q);
const ledgerRows = async () => Number((await sel("SELECT COUNT(*) n FROM journal_entries"))[0].n);
const vat = { vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false };
const mk = (userId: number, lines = [{ itemId: sugar, qtyMilli: 100_000, unitCost: 2000 }]) => PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-12-01", expectedDate: "2026-12-06", paymentTerms: "30 days", lines, userId });
const polist = async () => PU.listPurchaseOrders("2026-12-04");

// rights, in the database and not only on screen
await assert.rejects(mk(keeper), /right to create purchase orders/, "a storekeeper cannot create orders");
await assert.rejects(mk(acct), /accountant can look/, "an accountant is read-only");
// approval switched off (default): the order is approved at once, and creating it moves nothing
assert.equal(await PU.getApprovalLimit(), null);
const stock0 = await qty(sugar), led0 = await ledgerRows();
const a = await mk(mgr); assert.equal(a.stage, "approved"); assert.equal(await qty(sugar), stock0, "an order is not stock"); assert.equal(await ledgerRows(), led0, "an order makes no ledger entry");
// approval on: anything above 150,000 needs approval
await assert.rejects(PU.setApprovalLimit(-5), /whole TZS/); await PU.setApprovalLimit(150_000, owner); assert.equal(await PU.getApprovalLimit(), 150_000);
const small = await mk(mgr, [{ itemId: sugar, qtyMilli: 10_000, unitCost: 2000 }]); assert.equal(small.stage, "approved", "20,000 is under the limit");
const big = await mk(mgr); assert.equal(big.stage, "draft");
let o = (await polist()).find((x: any) => x.id === big.id); assert.equal(o.shown.label, "Draft"); assert.equal(o.paymentTerms, "30 days"); assert.equal(o.createdByName, "Mary Manager");
await assert.rejects(PU.receiveGoods({ poId: big.id, date: "2026-12-05", dueDate: "2027-01-04", ...vat, userId: owner, lines: [{ poLineId: o.lines[0].id, itemId: sugar, qtyMilli: 10_000, lineTotal: 20_000 }] }), /not been approved/, "no receiving against a draft");
await assert.rejects(PU.approvePurchaseOrder(big.id, mgr2), /not waiting for approval/, "a draft must be submitted first");
await assert.rejects(PU.submitPurchaseOrder(big.id, keeper), /right to submit/); await PU.submitPurchaseOrder(big.id, mgr); await assert.rejects(PU.submitPurchaseOrder(big.id, mgr), /not a draft/);
assert.equal((await polist()).find((x: any) => x.id === big.id).shown.label, "Pending approval");
await assert.rejects(PU.approvePurchaseOrder(big.id, mgr), /cannot approve an order you created/, "no self-approval for a manager");
await assert.rejects(PU.approvePurchaseOrder(big.id, keeper), /right to approve/); await assert.rejects(PU.approvePurchaseOrder(big.id, acct), /right to approve/);
await PU.approvePurchaseOrder(big.id, mgr2); o = (await polist()).find((x: any) => x.id === big.id); assert.equal(o.shown.label, "Approved, not sent"); assert.equal(o.approvedByName, "Mike Manager");
await assert.rejects(PU.markPoSent(big.id, keeper), /right to send/); await PU.markPoSent(big.id, mgr); assert.equal((await polist()).find((x: any) => x.id === big.id).shown.label, "Awaiting delivery");
// the owner may approve their own order; a rejected order is closed with its reason
const own = await mk(owner); await PU.submitPurchaseOrder(own.id, owner); await PU.approvePurchaseOrder(own.id, owner);
const rj = await mk(mgr); await PU.submitPurchaseOrder(rj.id, mgr); await assert.rejects(PU.rejectPurchaseOrder(rj.id, "", mgr2), /reason is required/); await PU.rejectPurchaseOrder(rj.id, "Too expensive", mgr2);
const rjv = (await polist()).find((x: any) => x.id === rj.id); assert.equal(rjv.shown.label, "Rejected"); assert.equal(rjv.status, "cancelled");

// on order is NOT stock
const onOrder = async () => (await PU.getOnOrder()).find((x: any) => x.itemId === sugar);
const oo0 = await onOrder(); assert.equal(oo0.onHand, stock0); assert.equal(oo0.onOrder, 100_000 /*a*/ + 10_000 /*small*/ + 100_000 /*big*/ + 100_000 /*own*/, "approved orders only; the draft/pending/rejected one is not counted");
assert.deepEqual(oo0.orders.sort(), [a, small, big, own].map((x: any) => x.number).sort());

// receiving: only people with the receiving right (a manager does not have it by default)
const line = (await polist()).find((x: any) => x.id === big.id).lines[0].id;
const recv = (userId: number, accepted: number, extra: object = {}, rejected = 0, reason = "") => PU.receiveGoods({ poId: big.id, date: "2026-12-05", dueDate: "2027-01-04", reference: "DN-1", ...vat, userId, ...extra, lines: [{ poLineId: line, itemId: sugar, qtyMilli: accepted, lineTotal: accepted / 1000 * 2000, rejectedMilli: rejected, rejectReason: reason }] });
await assert.rejects(recv(mgr, 10_000), /right to receive goods/, "managers do not receive by default");
// scenario A: partial
const g1 = await recv(keeper, 60_000); assert.equal(await qty(sugar), stock0 + 60_000); o = (await polist()).find((x: any) => x.id === big.id); assert.equal(o.shown.label, "Part received"); assert.equal(o.lines[0].remaining, 40_000);
assert.equal((await onOrder()).onOrder, oo0.onOrder - 60_000, "on order falls as goods are accepted");
// scenario B: 40 delivered, 30 accepted, 10 rejected -> only 30 enters stock; reason required
await assert.rejects(recv(keeper, 30_000, {}, 10_000, ""), /say why/);
const stockB = await qty(sugar), jeB = await ledgerRows(); const g2 = await recv(keeper, 30_000, {}, 10_000, "Damaged bags");
assert.equal(await qty(sugar), stockB + 30_000, "rejected goods never enter stock"); assert.ok(await ledgerRows() > jeB);
o = (await polist()).find((x: any) => x.id === big.id); assert.equal(o.lines[0].remaining, 10_000, "100 ordered, 90 accepted"); assert.equal(o.rejected, 10_000);
// scenario C: 15 delivered with 10 still due -> needs approval; a storekeeper cannot give it
await assert.rejects(recv(keeper, 15_000), /only 10 is still due/); await assert.rejects(recv(keeper, 15_000, { approveExcess: true }), /not allowed to approve extra stock/);
const stockC = await qty(sugar); await assert.rejects(recv(keeper, 15_000), /needs approval/); assert.equal(await qty(sugar), stockC, "a refused receipt changes nothing");
await PU.receiveGoods({ poId: big.id, date: "2026-12-05", dueDate: "2027-01-04", ...vat, userId: owner, approveExcess: true, lines: [{ poLineId: line, itemId: sugar, qtyMilli: 15_000, lineTotal: 30_000 }] });
assert.equal(await qty(sugar), stockC + 15_000, "approved extra is stocked"); o = (await polist()).find((x: any) => x.id === big.id); assert.equal(o.shown.label, "Fully received");
await assert.rejects(PU.cancelPurchaseOrder(a.id, "x", keeper), /right to cancel/);
// rejection-only delivery: records the refusal, no stock, no bill
const stockR = await qty(sugar), jeR = await ledgerRows(); const ro = await PU.receiveGoods({ poId: a.id, date: "2026-12-05", dueDate: "2027-01-04", ...vat, userId: keeper, lines: [{ poLineId: (await polist()).find((x: any) => x.id === a.id).lines[0].id, itemId: sugar, qtyMilli: 0, lineTotal: 0, rejectedMilli: 5_000, rejectReason: "Wet" }] });
assert.equal(ro.id, 0); assert.equal(await qty(sugar), stockR); assert.equal(await ledgerRows(), jeR);
const disc = await PU.listDiscrepancies(); assert.deepEqual(disc.map((x: any) => [x.kind, x.qty_milli]).sort(), [["excess", 5_000], ["rejected", 10_000], ["rejected", 5_000]].sort());
assert.equal(disc.find((x: any) => x.kind === "excess").approver, "Owner");
// matching
const m = (await PU.getPoMatching()).find((x: any) => x.id === big.id); assert.equal(m.lines[0].accepted, 105_000, "60+30+15 accepted"); assert.equal(m.grns.length, 3); assert.ok(m.lines[0].flags.some((f: string) => /rejected/.test(f)));
// the new rights reach existing managers once (and never an accountant)
const raw = async (id: number) => JSON.parse((await sel("SELECT perms FROM users WHERE id=?", [id]))[0].perms);
await d.execute("UPDATE users SET perms=? WHERE id=?", [JSON.stringify(["sell", "stock"]), mgr2]); await d.execute("DELETE FROM settings WHERE key LIKE 'perm_%'"); await Pos.initialisePos();
assert.deepEqual((await raw(mgr2)).sort(), ["books", "cashconfirm", "cashsend", "direct_receipt", "invoicing", "po_approve", "po_send", "purchasing", "receipt_approve", "receiving", "requisition", "sell", "stock"], "existing managers keep what they could do before (receiving, sending, excess approval, direct receipts)"); assert.ok(!(await raw(acct)).includes("receiving"));
await Pos.initialisePos(); assert.equal((await raw(mgr2)).length, 13, "granted only once");
// legacy rows: an order with no stage column value counts as approved
await d.execute("UPDATE purchase_orders SET stage='approved' WHERE id=?", [a.id]);
console.log("po e2e passed");
