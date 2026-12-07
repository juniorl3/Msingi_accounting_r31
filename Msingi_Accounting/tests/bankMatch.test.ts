import assert from "node:assert/strict";
import { matchStatement, parseDate, parseMoney, parseStatement, reconciliationCsv, statementCheck } from "../src/bankMatch.ts";
const L = (lineId: number, date: string, amount: number, description = "", entryNumber = `JE-${lineId}`) => ({ lineId, date, entryNumber, description, debit: Math.max(amount, 0), credit: Math.max(-amount, 0), amount });

assert.equal(parseMoney("1,250,000"), 1250000); assert.equal(parseMoney("(500)"), -500); assert.equal(parseMoney("-500.40"), -500); assert.equal(parseMoney("TZS 2 000"), 2000); assert.equal(parseMoney(""), 0); assert.equal(parseMoney("abc"), null); assert.equal(parseMoney("1.2.3"), null);
assert.equal(parseDate("05/11/2026"), "2026-11-05", "day first"); assert.equal(parseDate("2026-11-05"), "2026-11-05"); assert.equal(parseDate("5 Nov 2026"), "2026-11-05"); assert.equal(parseDate("05-Nov-2026"), "2026-11-05"); assert.equal(parseDate("31/02/2026"), null); assert.equal(parseDate("2026-11-05 14:30:10"), "2026-11-05"); assert.equal(parseDate("nonsense"), null);

// separate in/out columns, quoted commas, semicolon file, BOM, bad rows reported
let r = parseStatement('﻿Date,Description,Debit,Credit,Balance\n01/11/2026,"Deposit, cash",,"1,000,000",1000000\n02/11/2026,Bank charges,5000,,995000\nxx,Bad,1,,\n03/11/2026,Odd,abc,,\n04/11/2026,Zero,,,\n');
assert.deepEqual(r.lines.map(l => [l.date, l.amount, l.description]), [["2026-11-01", 1000000, "Deposit, cash"], ["2026-11-02", -5000, "Bank charges"]]); assert.equal(r.problems.length, 2);
r = parseStatement("Date;Narration;Amount\n01.11.2026;Salary;-300000\n02.11.2026;Sale;450000"); assert.deepEqual(r.lines.map(l => l.amount), [-300000, 450000]);
assert.deepEqual(parseStatement("Date;Narration;Amount\n01.11.2026;Salary;-300000", true).lines.map(l => l.amount), [300000], "flip for credit-side accounts");
assert.match(parseStatement("Foo,Bar\n1,2").problems[0], /No date column/); assert.match(parseStatement("Date,Description\n1/1/2026,x").problems[0], /No amount/);

// matching
const ledger = [L(1, "2026-11-01", 1_000_000, "Customer deposit"), L(2, "2026-11-03", -250_000, "Cheque 004 supplier"), L(3, "2026-11-04", 70_000, "Sale"), L(4, "2026-11-20", 70_000, "Sale"), L(5, "2026-11-10", -9_999, "Unpresented cheque")];
const stmt = parseStatement("Date,Description,Debit,Credit\n01/11/2026,Deposit,,1000000\n05/11/2026,CHQ 004 SUPPLIER,250000,\n04/11/2026,Mobile money,,70000\n20/11/2026,Mobile money,,70000\n06/11/2026,Bank charges,5000,\n").lines;
const m = matchStatement(stmt, ledger);
assert.equal(m.matches.length, 4); const by = (i: number) => m.matches.find(x => x.statement.index === i)!;
assert.equal(by(0).entry.lineId, 1); assert.equal(by(0).confidence, "exact");
assert.equal(by(1).entry.lineId, 2); assert.equal(by(1).confidence, "exact", "shared word 'supplier' even though 2 days apart"); 
assert.equal(by(2).entry.lineId, 3); assert.equal(by(3).entry.lineId, 4, "same amount twice: each pairs with its own date, not the other's");
assert.deepEqual(m.notInBooks.map(s => s.amount), [-5000], "bank charges are not in the books"); assert.equal(m.netNotInBooks, -5000);
assert.deepEqual(m.notOnStatement.map(e => e.lineId), [5], "the unpresented cheque stays outstanding"); assert.equal(m.ambiguous.length, 0);
// amount alone is not enough: too far apart = no match
assert.equal(matchStatement([{ index: 0, date: "2026-11-01", description: "x", amount: 70_000, ref: "" }], [L(9, "2026-11-20", 70_000)]).matches.length, 0);
// ambiguity: one statement line, two equally good ledger entries -> a person decides
const am = matchStatement([{ index: 0, date: "2026-11-05", description: "", amount: 500, ref: "" }], [L(1, "2026-11-04", 500, "a"), L(2, "2026-11-06", 500, "b")]);
assert.equal(am.matches.length, 0); assert.equal(am.ambiguous.length, 1); assert.equal(am.ambiguous[0].candidates.length, 2); assert.equal(am.notOnStatement.length, 0, "candidates are not reported as outstanding");
// one-to-one: two statement lines, one ledger entry
const one = matchStatement([{ index: 0, date: "2026-11-05", description: "", amount: 500, ref: "" }, { index: 1, date: "2026-11-05", description: "", amount: 500, ref: "" }], [L(1, "2026-11-05", 500)]);
assert.equal(one.matches.length + one.ambiguous.length, 2 - one.notInBooks.length); assert.equal(one.matches.length, 1); assert.equal(one.notInBooks.length, 1, "the ledger entry is used once");
// statement self-check
assert.deepEqual(statementCheck(stmt, 100, 100 + 1_000_000 - 250_000 + 140_000 - 5000), { movements: 885_000, difference: 0 }); assert.equal(statementCheck(stmt, null, 5).difference, null);
const csv = reconciliationCsv("1010", "2026-11-30", 885_000, m); assert.ok(csv.includes("On statement, not in books")); assert.ok(csv.includes("In books, not on statement"));
console.log("bank match tests passed");
