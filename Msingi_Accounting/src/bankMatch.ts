// Advanced bank reconciliation. PURE. Reads a bank or mobile-money statement (CSV) and SUGGESTS which ledger entries it matches.
// It never posts anything: unmatched statement lines are listed for a person to record, and ticking is still done in the reconciliation worksheet.
import type { RecLine } from "./accountingCalc.ts";

export type StatementLine = { index: number; date: string; description: string; amount: number; ref: string }; // amount: money IN is positive, money OUT is negative
export type ParseResult = { lines: StatementLine[]; problems: string[] };

function splitCsv(row: string, sep: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (q) { if (c === '"') { if (row[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === sep) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur); return out.map(s => s.trim());
}
/** Whole shillings from text such as "1,250,000", "(500)", "-500.00", "TZS 2 000". Empty is 0; anything else unreadable is null. */
export function parseMoney(s: string): number | null {
  let t = s.trim(); if (!t) return 0;
  let neg = false; if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  t = t.replace(/TZS|TSH|TSHS/gi, "").replace(/[\s, ]/g, ""); if (t.startsWith("-")) { neg = !neg; t = t.slice(1); } else if (t.startsWith("+")) t = t.slice(1);
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Math.round(Number(t)); return neg ? -n : n;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** ISO date from 2026-11-05, 05/11/2026, 05-11-2026 or 5 Nov 2026 (day first, as used in Tanzania). */
export function parseDate(s: string): string | null {
  const t = s.trim().replace(/[T ]\d{1,2}:\d{2}(:\d{2})?.*$/, ""); let y: number, m: number, d: number, r: RegExpMatchArray | null;
  if ((r = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) { d = +r[1]; m = +r[2]; y = +r[3]; }
  else if ((r = t.match(/^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*[ ,-]*(\d{4})$/))) { d = +r[1]; m = MONTHS.indexOf(r[2].toLowerCase()) + 1; y = +r[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d)); if (m < 1 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const has = (h: string, ...w: string[]) => w.some(x => h.includes(x));
/** Reads a statement with a header row. Needs a date column and either one amount column or separate money-in / money-out columns. Bad rows are reported, not guessed. */
export function parseStatement(text: string, flip = false): ParseResult {
  const rows = text.replace(/^﻿/, "").split(/\r?\n/).filter(r => r.trim()); const problems: string[] = [];
  if (rows.length < 2) return { lines: [], problems: ["The statement has no rows."] };
  const sep = [",", ";", "\t"].map(s => [s, rows[0].split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const head = splitCsv(rows[0], sep).map(h => h.toLowerCase());
  const find = (...w: string[]) => head.findIndex(h => has(h, ...w));
  const iDate = find("date"), iDesc = find("description", "narration", "details", "particulars", "memo"), iRef = find("reference", "ref", "cheque", "transaction id", "receipt");
  const iIn = find("credit", "deposit", "money in", "paid in", "received"), iOut = find("debit", "withdraw", "money out", "paid out"), iAmt = head.findIndex(h => h === "amount" || h.startsWith("amount"));
  if (iDate < 0) return { lines: [], problems: ["No date column found. The first row should have headings such as Date, Description, Debit, Credit."] };
  if (iAmt < 0 && (iIn < 0 || iOut < 0)) return { lines: [], problems: ["No amount found. Use one Amount column, or separate Debit (money out) and Credit (money in) columns."] };
  const lines: StatementLine[] = [];
  rows.slice(1).forEach((row, n) => {
    const c = splitCsv(row, sep), at = `Row ${n + 2}`, date = parseDate(c[iDate] ?? "");
    if (!date) { problems.push(`${at}: unreadable date “${c[iDate] ?? ""}”. Skipped.`); return; }
    let amount: number | null;
    if (iAmt >= 0) amount = parseMoney(c[iAmt] ?? "");
    else { const i = parseMoney(c[iIn] ?? ""), o = parseMoney(c[iOut] ?? ""); amount = i === null || o === null ? null : Math.abs(i) - Math.abs(o); }
    if (amount === null) { problems.push(`${at}: unreadable amount. Skipped.`); return; }
    if (amount === 0) return;
    lines.push({ index: lines.length, date, description: (iDesc >= 0 ? c[iDesc] : "") ?? "", amount: flip ? -amount : amount, ref: iRef >= 0 ? c[iRef] ?? "" : "" });
  });
  return { lines, problems };
}

export type Match = { statement: StatementLine; entry: RecLine; confidence: "exact" | "likely"; dayGap: number; why: string };
export type MatchResult = { matches: Match[]; ambiguous: Array<{ statement: StatementLine; candidates: RecLine[] }>; notInBooks: StatementLine[]; notOnStatement: RecLine[]; netNotInBooks: number };
const days = (a: string, b: string) => Math.round(Math.abs(Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000);
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4));
const shares = (a: string, b: string) => { const x = words(a), y = words(b); for (const w of x) if (y.has(w)) return w; return null; };

/**
 * Pairs statement lines with ledger lines of the SAME amount whose dates are within `tolerance` days. One to one, strictest first:
 * same amount + same date or a shared reference word = "exact"; otherwise nearby date = "likely". When a statement line could be paired
 * with several equally good ledger entries it is left as "ambiguous" for a person to decide. Nothing is ever matched by amount alone.
 */
export function matchStatement(stmt: StatementLine[], ledger: RecLine[], tolerance = 5): MatchResult {
  const used = new Set<number>(), matches: Match[] = [], ambiguous: MatchResult["ambiguous"] = [], left: StatementLine[] = [];
  const score = (s: StatementLine, e: RecLine) => {
    const gap = days(s.date, e.date); if (e.amount !== s.amount || gap > tolerance) return null;
    const word = shares(s.description + " " + s.ref, e.description + " " + e.entryNumber) ?? (s.ref && e.description.includes(s.ref) ? s.ref : null);
    return { gap, word, exact: gap === 0 || !!word };
  };
  // pass 1: exact; pass 2: likely. Within a pass, lines with exactly one candidate go first, so a unique pairing is never stolen by an ambiguous one.
  const pending = [...stmt];
  for (const pass of ["exact", "likely"] as const) {
    const todo = pending.splice(0, pending.length);
    for (const s of todo) {
      const cands = ledger.filter(e => !used.has(e.lineId)).map(e => ({ e, sc: score(s, e) })).filter(x => x.sc && (pass === "likely" || x.sc.exact)) as Array<{ e: RecLine; sc: NonNullable<ReturnType<typeof score>> }>;
      if (!cands.length) { pending.push(s); continue; }
      cands.sort((a, b) => a.sc.gap - b.sc.gap);
      const best = cands.filter(c => c.sc.gap === cands[0].sc.gap && !!c.sc.word === !!cands[0].sc.word);
      if (best.length === 1) { used.add(best[0].e.lineId); matches.push({ statement: s, entry: best[0].e, confidence: pass, dayGap: best[0].sc.gap, why: best[0].sc.word ? `same amount, shared “${best[0].sc.word}”` : best[0].sc.gap === 0 ? "same amount and date" : `same amount, ${best[0].sc.gap} day${best[0].sc.gap === 1 ? "" : "s"} apart` }); }
      else { ambiguous.push({ statement: s, candidates: best.map(b => b.e) }); }
    }
  }
  left.push(...pending);
  const amb = new Set(ambiguous.map(a => a.statement.index));
  // an ambiguous statement line may have lost its candidates to later exact matches: if only one is free now, it is no longer ambiguous
  const notInBooks = left.filter(s => !amb.has(s.index)).sort((a, b) => a.date.localeCompare(b.date));
  const ambIds = new Set(ambiguous.flatMap(a => a.candidates.map(c => c.lineId)));
  const notOnStatement = ledger.filter(e => !used.has(e.lineId) && !ambIds.has(e.lineId));
  matches.sort((a, b) => a.statement.index - b.statement.index);
  return { matches, ambiguous, notInBooks, notOnStatement, netNotInBooks: notInBooks.reduce((s, l) => s + l.amount, 0) };
}

/** Does the statement agree with itself? opening + movements = closing. Returns the difference (0 = fine) or null if no opening/closing was given. */
export function statementCheck(lines: StatementLine[], opening: number | null, closing: number | null): { movements: number; difference: number | null } {
  const movements = lines.reduce((s, l) => s + l.amount, 0);
  return { movements, difference: opening === null || closing === null ? null : opening + movements - closing };
}

/** Reconciliation report as CSV: what matched, what the books are missing, what is still outstanding. */
export function reconciliationCsv(account: string, date: string, statementBalance: number, r: MatchResult): string {
  const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`, rows: Array<Array<string | number>> = [[`Account ${account}`, `Statement date ${date}`, `Statement balance ${statementBalance}`], [], ["Section", "Date", "Description", "Amount", "Matched to / note"]];
  for (const m of r.matches) rows.push(["Matched", m.statement.date, m.statement.description, m.statement.amount, `${m.entry.entryNumber} (${m.confidence}: ${m.why})`]);
  for (const a of r.ambiguous) rows.push(["Needs a decision", a.statement.date, a.statement.description, a.statement.amount, a.candidates.map(c => c.entryNumber).join(" or ")]);
  for (const s of r.notInBooks) rows.push(["On statement, not in books", s.date, s.description, s.amount, "Record this in the books if it is genuine (fees, interest, direct deposits)"]);
  for (const e of r.notOnStatement) rows.push(["In books, not on statement", e.date, e.description, e.amount, `${e.entryNumber}: outstanding (not yet cleared)`]);
  return "﻿" + rows.map(r => r.map(q).join(",")).join("\r\n");
}
