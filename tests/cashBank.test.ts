import assert from "node:assert/strict";
import { checkSend, daysBetween, flagLate } from "../src/cashBankLogic.ts";
import { printFileName, wrapPrintDoc } from "../src/printDoc.ts";
assert.equal(daysBetween("2026-12-01", "2026-12-05"), 4); assert.equal(daysBetween("2026-12-05", "2026-12-01"), 0); assert.equal(daysBetween("2026-12-30", "2027-01-02"), 3);
assert.equal(flagLate("2026-12-01", "2026-12-04", 3), false, "exactly 3 days is not late yet"); assert.equal(flagLate("2026-12-01", "2026-12-05", 3), true);
assert.deepEqual(checkSend({ amount: 100, book: 500 }), { overShort: 0, available: 500 });
assert.deepEqual(checkSend({ amount: 100, book: 500, counted: 450 }), { overShort: -50, available: 450 }, "a shortage is reported separately");
assert.deepEqual(checkSend({ amount: 100, book: 500, counted: 520 }), { overShort: 20, available: 520 });
assert.throws(() => checkSend({ amount: 600, book: 500 }), /holds only TZS 500/); assert.throws(() => checkSend({ amount: 480, book: 500, counted: 450 }), /by your count/);
assert.throws(() => checkSend({ amount: 0, book: 500 }), /whole TZS/); assert.throws(() => checkSend({ amount: 1.5, book: 500 }), /whole TZS/); assert.throws(() => checkSend({ amount: 5, book: 500, counted: -1 }), /counted/);
// printing helpers
assert.match(wrapPrintDoc("A & B", "<p>x</p>"), /<title>A &amp; B<\/title>.*<p>x<\/p>/s); const full = "<!doctype html><title>t</title>hi"; assert.equal(wrapPrintDoc("t", full), full, "a complete page is kept as it is");
assert.equal(printFileName("Trial balance (Dec)", "2026-12-05"), "Trial-balance-Dec-2026-12-05.html"); assert.equal(printFileName("???", "2026-12-05"), "report-2026-12-05.html");
console.log("cash bank tests passed");
