import assert from "node:assert/strict";
import { DEFAULT_RULES, byOf, describeDetails, eventsCsv, filterEvents, findExceptions, summariseByUser } from "../src/auditPlus.ts";
import type { AuditEvent } from "../src/auditPlus.ts";
let n = 0;
const E = (o: Partial<AuditEvent>): AuditEvent => ({ key: `k${n++}`, source: "till", at: "2026-12-01 10:00:00", kind: "refund", area: "Sales", userId: 1, user: "Amina", approverId: null, approver: "", ref: "STK-000001", amount: 10_000, text: "", ...o });
const ev = [E({}), E({ kind: "void", amount: 150_000, userId: 2, user: "Juma", at: "2026-12-01 23:30:00" }), E({ kind: "discount", amount: 500 }), E({ kind: "drawer", amount: 0 }),
  E({ kind: "override_failed", userId: 2, user: "Juma", amount: 0 }), E({ kind: "override_failed", userId: 2, user: "Juma", amount: 0 }), E({ kind: "override_failed", userId: 2, user: "Juma", amount: 0 }),
  E({ kind: "shift_close", amount: -12_000, source: "till" }), E({ kind: "REVERSE", source: "system", area: "Ledger", userId: null, user: "", amount: 0, text: "journal entry #4" }), E({ kind: "PERIOD_LOCK", source: "system", userId: null, user: "", amount: 0, at: "2026-12-02 03:00:00" }),
  E({ kind: "refund", approverId: 1, userId: 1, amount: 1_000 }), E({ kind: "login_failed", userId: 3, user: "Neema", amount: 0 }), E({ kind: "login_failed", userId: 3, user: "Neema", amount: 0 }), E({ kind: "login_failed", userId: 3, user: "Neema", amount: 0 })];
// filters
assert.equal(filterEvents(ev, { users: [2] }).length, 4); assert.equal(filterEvents(ev, { kinds: ["refund"] }).length, 2); assert.equal(filterEvents(ev, { areas: ["Ledger"] }).length, 1);
assert.equal(filterEvents(ev, { minAmount: 100_000 }).length, 1); assert.equal(filterEvents(ev, { text: "juma" }).length, 4); assert.equal(filterEvents(ev, { text: "journal reversed" }).length, 1, "search matches the readable event name"); assert.equal(filterEvents(ev, {}).length, ev.length);
// summary by user
const sm = summariseByUser(ev), juma = sm.find(s => s.userId === 2)!, am = sm.find(s => s.userId === 1)!;
assert.deepEqual([juma.voids, juma.voidTotal, juma.failed], [1, 150_000, 3]); assert.deepEqual([am.refunds, am.refundTotal, am.discounts, am.drawers], [2, 11_000, 1, 1]); assert.equal(sm.find(s => s.userId === null)!.sensitive, 2);
assert.equal(sm.find(s => s.userId === 3)!.failed, 3);
// exceptions
const ex = findExceptions(ev), rule = (r: string) => ex.find(x => x.rule === r);
assert.equal(rule("after_hours")!.events.length, 2, "the 23:30 void and the 03:00 period lock"); assert.equal(rule("after_hours")!.severity, "high");
assert.equal(rule("large_reversal")!.events.length, 1); assert.equal(rule("failed_overrides")!.events.length, 3); assert.equal(rule("failed_signins")!.events.length, 3);
assert.equal(rule("shift_difference")!.events.length, 1); assert.equal(rule("self_approved")!.events.length, 1); assert.equal(rule("sensitive_changes")!.events.length, 1); assert.equal(rule("journal_reversals")!.events.length, 1);
assert.equal(rule("frequent_reversals"), undefined, "below the limit"); assert.equal(findExceptions(ev, { ...DEFAULT_RULES, reversalLimit: 2 }).some(x => x.rule === "frequent_reversals"), true);
assert.ok(ex[0].severity === "high" && ex[ex.length - 1].severity === "low", "most serious first");
assert.deepEqual(findExceptions([E({ at: "2026-12-01 12:00:00", amount: 5_000 })]), [], "a normal refund raises nothing");
// helpers
assert.equal(byOf('{"by":7,"x":1}'), 7); assert.equal(byOf("nope"), null); assert.equal(byOf('{"by":null}'), null);
assert.equal(describeDetails("stock_transfer", "3", '{"ref":"TRF-00003","by":1,"lines":[{"a":1}]}'), "stock transfer #3 · ref: TRF-00003"); assert.match(describeDetails("x", "1", "not json"), /not json/);
const csv = eventsCsv([E({ text: 'say "hi"' })]); assert.ok(csv.includes('"say ""hi"""')); assert.ok(csv.startsWith("﻿"));
console.log("audit plus tests passed");
