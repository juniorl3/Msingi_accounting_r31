import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), PU = await imp("purchasingDb.ts"), PM = await imp("permissions.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns(); await Pos.initialisePos(); await PU.initialisePurchasing();
const d = await D.db(); const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
const owner = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const mk = async (key: string, name: string) => { const j = PM.JOB_ROLES.find((x: any) => x.key === key); return U.createUser({ name, username: name.toLowerCase().split(" ")[0], role: j.role, secret: name.toLowerCase() + "-pass1", perms: j.perms, discountLimitPct: 0 }, owner); };
const req = await mk("requester", "Rita Requester"), sm = await mk("store_manager", "Sidi Storemanager"), ap = await mk("approver", "Asha Approver"), proc = await mk("procurement", "Pius Procurement"), keeper = await mk("storekeeper", "Kito Keeper"), acc = await mk("ap_accountant", "Zuri Accountant");
const sup = await P.createParty("supplier", { name: "ABC Wholesale" });
const sugar = (await I.saveItem({ code: "SUG", name: "Sugar 1kg", kind: "stock", unit: "kg", price: 3000, vat: "none" })).id;
const oil = (await I.saveItem({ code: "OIL", name: "Oil 5L", kind: "stock", unit: "l", price: 9000, vat: "none" })).id;
const qty = async (id: number) => Number((await sel("SELECT qty_milli q FROM items WHERE id=?", [id]))[0].q);
const jes = async () => Number((await sel("SELECT COUNT(*) n FROM journal_entries"))[0].n);
const bal = async (code: string) => Number((await sel(`SELECT COALESCE(SUM(l.debit_tzs-l.credit_tzs),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id JOIN journal_entries j ON j.id=l.journal_entry_id WHERE a.code=? AND j.status IN ('posted','reversed')`, [code]))[0].b);
const vat = { vatTreatment: "none", vatRate: 18, amountIncludesVat: true, vatRegistered: false };
const pos = async () => PU.listPurchaseOrders("2026-12-04");
const find = async (id: number) => (await pos()).find((x: any) => x.id === id);

// ---- the six jobs hold exactly the rights in the matrix ----
const can = async (id: number, p: string) => { const u = await U.getUserById?.(id) ?? null; const raw = JSON.parse((await sel("SELECT role,perms FROM users WHERE id=?", [id]))[0].perms); return raw.includes(p); };
assert.ok(await can(req, "requisition") && !(await can(req, "purchasing")) && !(await can(req, "po_approve")) && !(await can(req, "receiving")), "requester");
assert.ok((await can(sm, "purchasing")) && !(await can(sm, "po_approve")) && !(await can(sm, "receiving")) && (await can(sm, "receipt_approve")) && !(await can(sm, "po_send")), "store manager prepares, never approves, escalates differences");
assert.ok((await can(ap, "po_approve")) && (await can(ap, "receipt_approve")) && !(await can(ap, "receiving")) && !(await can(ap, "po_send")), "approver");
assert.ok((await can(proc, "po_send")) && (await can(proc, "purchasing")) && !(await can(proc, "po_approve")) && !(await can(proc, "receiving")), "procurement");
assert.ok((await can(keeper, "receiving")) && !(await can(keeper, "purchasing")) && !(await can(keeper, "direct_receipt")) && !(await can(keeper, "receipt_approve")), "storekeeper receives only against orders and cannot approve extra");
assert.ok((await can(acc, "verifybills")) && (await can(acc, "books")) && !(await can(acc, "receiving")), "accountant matches and pays");
for (const [u, page, ok] of [[req, "requisitions", true], [req, "purchases", false], [keeper, "purchases", true], [proc, "purchases", true], [acc, "purchases", true], [acc, "bills", true], [req, "bills", false]] as const) {
  const r = (await sel("SELECT role,perms FROM users WHERE id=?", [u]))[0]; assert.equal(PM.canOpenPage({ role: r.role, perms: PM.parsePerms(r.perms) }, page), ok, `${u} ${page}`);
}
assert.equal(PM.homePage({ role: "cashier", perms: ["requisition"] }), "requisitions"); assert.equal(PM.homePage({ role: "cashier", perms: ["receiving", "requisition"] }), "purchases");

// ---- purchase request -> PO draft ----
await PU.setApprovalLimit(0, owner); // every order needs approval
const t = "2099-01-01";
await assert.rejects(PU.createRequisition({ itemId: sugar, qtyMilli: 50_000, reason: "Low", requiredDate: t, userId: keeper === 0 ? 0 : acc }), /right to raise purchase requests/, "the accountant job cannot raise requests");
await assert.rejects(PU.createRequisition({ itemId: sugar, qtyMilli: 50_000, reason: "", requiredDate: t, userId: req }), /why/); await assert.rejects(PU.createRequisition({ itemId: sugar, qtyMilli: 50_000, reason: "x", requiredDate: "2020-01-01", userId: req }), /past/);
const r1 = await PU.createRequisition({ itemId: sugar, qtyMilli: 50_000, reason: "Running low", requiredDate: t, userId: req }), r2 = await PU.createRequisition({ itemId: sugar, qtyMilli: 30_000, reason: "Promo", requiredDate: t, userId: keeper }), r3 = await PU.createRequisition({ itemId: oil, qtyMilli: 10_000, reason: "Café", requiredDate: t, userId: keeper });
assert.equal((await PU.listRequisitions(req)).length, 1, "a requester sees only their own"); assert.equal((await PU.listRequisitions(sm)).length, 3, "the store manager sees all"); assert.equal((await PU.listRequisitions(keeper)).length, 2);
await assert.rejects(PU.cancelRequisition(r1.id, keeper), /right to cancel someone else/); await assert.rejects(PU.rejectRequisition(r3.id, "no", req), /right to review/);
await PU.rejectRequisition(r3.id, "Use the other supplier", sm); assert.equal((await PU.listRequisitions(sm)).find((x: any) => x.id === r3.id).status, "rejected");
const stock0 = await qty(sugar), je0 = await jes();
await assert.rejects(PU.convertRequisitions({ ids: [r1.id, r2.id], supplierId: sup, unitCosts: {}, orderDate: "2026-12-04", expectedDate: "2026-12-10", userId: req }), /right to create purchase orders/);
await assert.rejects(PU.convertRequisitions({ ids: [r1.id, r3.id], supplierId: sup, unitCosts: { [sugar]: 2000 }, orderDate: "2026-12-04", expectedDate: "2026-12-10", userId: sm }), /already rejected/, "nothing is created when one request cannot be used");
assert.equal((await pos()).length, 0);
const po = await PU.convertRequisitions({ ids: [r1.id, r2.id], supplierId: sup, unitCosts: { [sugar]: 2000 }, orderDate: "2026-12-04", expectedDate: "2026-12-10", paymentTerms: "30 days", userId: sm });
let o = await find(po.id); assert.equal(po.stage, "draft"); assert.equal(o.lines.length, 1, "same item combined"); assert.equal(o.lines[0].ordered, 80_000); assert.equal(o.value, 160_000);
assert.equal(await qty(sugar), stock0); assert.equal(await jes(), je0, "requests and orders never touch stock or the books");
assert.deepEqual((await PU.listRequisitions(sm)).filter((x: any) => x.status === "converted").map((x: any) => x.poNumber), [po.number, po.number]);
// ---- draft: edit, submit, return, resubmit ----
await assert.rejects(PU.updateDraftPurchaseOrder(po.id, { expectedDate: "2026-12-12", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 2000 }], userId: req }), /right to edit/);
await PU.updateDraftPurchaseOrder(po.id, { expectedDate: "2026-12-12", paymentTerms: "14 days", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 2000 }], userId: sm }); o = await find(po.id); assert.deepEqual([o.lines[0].ordered, o.expectedDate, o.paymentTerms], [70_000, "2026-12-12", "14 days"]);
await PU.submitPurchaseOrder(po.id, sm); await assert.rejects(PU.updateDraftPurchaseOrder(po.id, { expectedDate: "2026-12-12", lines: [{ itemId: sugar, qtyMilli: 1_000, unitCost: 1 }], userId: sm }), /no longer a draft/);
await assert.rejects(PU.approvePurchaseOrder(po.id, sm), /right to approve/, "the store manager cannot approve"); await assert.rejects(PU.returnPurchaseOrder(po.id, "", ap), /what needs to change/);
await PU.returnPurchaseOrder(po.id, "Check the price", ap); o = await find(po.id); assert.equal(o.shown.label, "Draft"); assert.equal(o.returnNote, "Check the price");
await PU.updateDraftPurchaseOrder(po.id, { expectedDate: "2026-12-12", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 1900 }], userId: sm }); assert.equal((await find(po.id)).returnNote, "", "the note clears when it is edited"); await PU.submitPurchaseOrder(po.id, sm);
await PU.approvePurchaseOrder(po.id, ap);
// ---- send needs its own right; amendments are controlled ----
await assert.rejects(PU.markPoSent(po.id, sm), /right to send/); await assert.rejects(PU.markPoSent(po.id, ap), /right to send/); await PU.markPoSent(po.id, proc); assert.equal((await find(po.id)).shown.label, "Awaiting delivery");
await assert.rejects(PU.amendPurchaseOrder(po.id, { reason: "", lines: [{ itemId: sugar, qtyMilli: 90_000, unitCost: 1900 }], userId: proc }), /reason/); await assert.rejects(PU.amendPurchaseOrder(po.id, { reason: "x", lines: [{ itemId: sugar, qtyMilli: 90_000, unitCost: 1900 }], userId: keeper }), /right to amend/);
await assert.rejects(PU.amendPurchaseOrder(po.id, { reason: "same", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 1900 }], userId: proc }), /Nothing was changed/);
// partial receipt, then an amendment cannot go below what arrived
const line = (await find(po.id)).lines[0].id;
const recv = (userId: number, accepted: number, extra: object = {}) => PU.receiveGoods({ poId: po.id, date: "2026-12-05", dueDate: "2027-01-04", reference: "DN-1", ...vat, userId, ...extra, lines: [{ poLineId: line, itemId: sugar, qtyMilli: accepted, lineTotal: accepted / 1000 * 1900 }] });
await recv(keeper, 20_000); assert.equal(await qty(sugar), stock0 + 20_000);
await assert.rejects(PU.amendPurchaseOrder(po.id, { reason: "cut", lines: [{ itemId: sugar, qtyMilli: 10_000, unitCost: 1900 }], userId: proc }), /already been received/);
const am = await PU.amendPurchaseOrder(po.id, { reason: "Supplier price rose", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 2100 }], userId: proc });
assert.deepEqual(am, { revision: 1, reapproval: true }, "approval is on, so the revised order goes back for approval"); o = await find(po.id); assert.equal(o.shown.label, "Pending approval"); assert.equal(o.revision, 1); assert.equal(o.sent, false, "must be sent again");
await assert.rejects(recv(keeper, 10_000), /not been approved/, "no receiving while the revision awaits approval");
await assert.rejects(PU.approvePurchaseOrder(po.id, proc), /right to approve/); await PU.approvePurchaseOrder(po.id, ap);
const rev = (await sel("SELECT * FROM po_revisions WHERE po_id=?", [po.id]))[0]; assert.equal(rev.rev_no, 1); assert.match(rev.before_json, /1900/); assert.match(rev.after_json, /2100/); assert.equal(rev.reason, "Supplier price rose"); assert.equal(rev.created_by, proc);
// below the limit an amendment needs no new approval
await PU.setApprovalLimit(10_000_000, owner); const am2 = await PU.amendPurchaseOrder(po.id, { reason: "Add a day", expectedDate: "2026-12-13", lines: [{ itemId: sugar, qtyMilli: 70_000, unitCost: 2100 }, { itemId: oil, qtyMilli: 5_000, unitCost: 8000 }], userId: proc });
assert.deepEqual(am2, { revision: 2, reapproval: false }); assert.equal((await find(po.id)).lines.length, 2); await PU.setApprovalLimit(0, owner);
// ---- direct receipt is separately authorised; excess needs the discrepancy right ----
await assert.rejects(PU.receiveGoods({ supplierId: sup, paymentMethod: "cash", date: "2026-12-05", dueDate: "2026-12-05", ...vat, userId: keeper, lines: [{ itemId: oil, qtyMilli: 1_000, lineTotal: 8000 }] }), /without a purchase order/, "a storekeeper cannot receive without an order");
await assert.rejects(recv(keeper, 60_000, { approveExcess: true }), /not allowed to approve extra stock/); await assert.rejects(recv(sm, 60_000), /right to receive goods/, "the store manager does not receive");
const rejRows = async () => (await PU.listDiscrepancies()).length; const dd = await rejRows();
await recv(keeper, 50_000); assert.equal(await qty(sugar), stock0 + 70_000); await assert.rejects(recv(keeper, 5_000), /only 0 is still due/);
await PU.receiveGoods({ poId: po.id, date: "2026-12-05", dueDate: "2027-01-04", ...vat, userId: ap === 0 ? 0 : keeper, lines: [{ poLineId: line, itemId: sugar, qtyMilli: 0, lineTotal: 0, rejectedMilli: 3_000, rejectReason: "Wet" }] });
assert.equal(await rejRows(), dd + 1);
// ---- GRNI: goods received are accrued; the invoice posts the bill ----
assert.equal(await PU.getGrniMode(), false); await PU.setGrniMode(true, owner); assert.equal(await PU.getGrniMode(), true);
const po2 = await PU.createPurchaseOrder({ supplierId: sup, orderDate: "2026-12-04", expectedDate: "2026-12-10", lines: [{ itemId: oil, qtyMilli: 10_000, unitCost: 8000 }], userId: sm }); await PU.submitPurchaseOrder(po2.id, sm); await PU.approvePurchaseOrder(po2.id, ap);
const l2 = (await find(po2.id)).lines[0].id; const inv0 = await bal("1200"), ap0 = await bal("2000"), g0 = await bal("2050"), vatRec0 = await bal("1300");
const g = await PU.receiveGoods({ poId: po2.id, date: "2026-12-06", dueDate: "2027-01-05", reference: "DN-9", vatTreatment: "standard", vatRate: 18, amountIncludesVat: true, vatRegistered: true, userId: keeper, lines: [{ poLineId: l2, itemId: oil, qtyMilli: 10_000, lineTotal: 94_400 }] });
assert.equal(g.awaitingInvoice, true); assert.equal(g.billNumber, ""); assert.equal(g.net, 80_000, "94,400 including 18% VAT = 80,000 net");
assert.equal(await bal("1200") - inv0, 80_000, "Dr Inventory net"); assert.equal(await bal("2050") - g0, -80_000, "Cr GRNI"); assert.equal(await bal("2000"), ap0, "no payable yet"); assert.equal(await bal("1300"), vatRec0, "no input VAT yet");
assert.equal((await find(po2.id)).invoiceStatus, "1 delivery awaiting invoice"); assert.equal((await PU.listUnverified()).length, 1); assert.equal((await PU.listUnverified())[0].accruedNet, 80_000);
for (const c of await PU.purchasingChecks()) assert.ok(c.ok, c.name + " " + c.detail);
// a price-match check: order was priced before VAT at 8,000; received net 80,000 for 10 -> 8,000 each, so NO false flag from VAT
const m = (await PU.getPoMatching()).find((x: any) => x.id === po2.id); assert.deepEqual(m.lines[0].flags, [], "VAT-inclusive entry is compared before VAT");
// invoice verification rights and variance control
const inv = (over: object = {}) => ({ grnId: g.id, invoiceNo: "INV-77", invoiceDate: "2026-12-07", dueDate: "2027-01-06", amount: 94_400, vatTreatment: "standard", vatRate: 18, amountIncludesVat: true, userId: acc, ...over });
await assert.rejects(PU.verifyInvoice(inv({ userId: keeper })), /right to verify/); await assert.rejects(PU.verifyInvoice(inv({ invoiceNo: " " })), /invoice number/);
await assert.rejects(PU.verifyInvoice(inv({ amount: 118_000 })), /by more than 5%/, "a 25% price difference needs an approver"); await assert.rejects(PU.verifyInvoice(inv({ amount: 118_000, approveVariance: true })), /not allowed to approve a price difference/, "the accountant cannot approve their own variance");
assert.equal(await bal("2000"), ap0, "refused invoices post nothing");
await PU.setVariancePct(30, owner); assert.equal(await PU.getVariancePct(), 30);
const ok = await PU.verifyInvoice(inv({ amount: 118_000 })); assert.equal(ok.variance, 20_000); assert.equal(ok.invoiceNet, 100_000);
assert.equal(await bal("2050"), g0, "GRNI is cleared by the invoice"); assert.equal(await bal("2000") - ap0, -118_000, "Cr Accounts Payable for the invoice total"); assert.equal(await bal("1300") - vatRec0, 18_000, "Input VAT on the invoice");
assert.equal(await bal("1200") - inv0, 80_000, "inventory stays at what was received; stock and ledger still agree"); assert.equal(await bal("5000") >= 20_000, true, "the 20,000 price difference is expensed");
assert.equal((await sel("SELECT value_tzs v FROM items WHERE id=?", [oil]))[0].v, Number((await sel("SELECT value_tzs v FROM items WHERE id=?", [oil]))[0].v)); const sum = (await sel("SELECT SUM(value_tzs) v FROM items WHERE kind='stock'"))[0].v; assert.equal(await bal("1200"), Number(sum), "inventory ledger equals stock value");
await assert.rejects(PU.verifyInvoice(inv()), /already has a verified invoice/); assert.equal((await PU.listUnverified()).length, 0); assert.equal((await find(po2.id)).invoiceStatus, "Invoiced and matched");
for (const c of await PU.purchasingChecks()) assert.ok(c.ok, c.name + " " + c.detail);
// reversing the delivery reverses the accrual AND the bill together
const ev = Number((await sel("SELECT event_id e FROM goods_receipts WHERE id=?", [g.id]))[0].e); await I.voidStockEvent(ev, "2026-12-08", "Wrong goods", { userId: owner });
assert.equal(await bal("2050"), g0); assert.equal(await bal("2000"), ap0, "the bill is reversed with the delivery"); assert.equal(await bal("1200"), inv0); assert.equal(await bal("1300"), vatRec0);
for (const c of await PU.purchasingChecks()) assert.ok(c.ok, c.name + " " + c.detail);
// ---- the audit trail of an order ----
const trail = await PU.getPoTrail(po.id); const txt = trail.map((x: any) => x.text).join(" | ");
assert.match(txt, /Order created|Created from purchase requests/); assert.match(txt, /Returned for changes: Check the price/); assert.match(txt, /Amended to revision 1: Supplier price rose \(sent for approval again\)/); assert.match(txt, /Goods received/); assert.match(txt, /Purchase request PR-/); assert.ok(trail.every((x: any) => x.at && x.who !== undefined)); assert.ok(trail.some((x: any) => x.who === "Pius Procurement"));
// ---- read-only (accountant view) ----
D.setViewOnly(true); try { await pos(); await PU.getOnOrder(); await PU.getPoMatching(); await PU.listUnverified(); await PU.listRequisitions(); await PU.getPoTrail(po.id); await assert.rejects(PU.markPoSent(po2.id, owner)); } finally { D.setViewOnly(false); }
console.log("po2 e2e passed");
