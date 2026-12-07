import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SW, SW_RECEIPT } from "../src/sw.ts";
import { translateText, tReceipt } from "../src/i18n.ts";
import { receiptText } from "../src/receipt.ts";

// ---- lookup rules
assert.equal(translateText("Save", "en"), "Save", "English is the source text");
assert.equal(translateText("Save", "sw"), "Hifadhi");
assert.equal(translateText("  Save ", "sw"), "  Hifadhi ", "surrounding spaces are kept (React splits text around values)");
assert.equal(translateText("Save\n   changes", "sw"), "Save\n   changes", "unknown text is left alone");
assert.equal(translateText("Stock\n  levels", "sw"), "Viwango vya hisa", "extra whitespace inside a label does not matter");
assert.equal(translateText("SAVE", "sw"), "HIFADHI", "ALL-CAPS labels stay in capitals");
assert.equal(translateText("STOCK & SALES", "sw"), "HISA NA MAUZO");
assert.equal(translateText("Cash received is 3,800 short of the total.", "sw"), "Fedha zilizopokelewa zimepungua kwa 3,800 kuliko jumla.", "text with a number or name filled in");
assert.equal(translateText("Locked. Amina, enter your password to continue, or sign in as someone else.", "sw"), "Imefungwa. Amina, andika nenosiri lako kuendelea, au ingia kama mtu mwingine.");
assert.equal(translateText("Juma's Shop & Co", "sw"), "Juma's Shop & Co", "names and other business data are never translated");
assert.equal(translateText("", "sw"), "");

// ---- dictionary integrity
const bad: string[] = [];
const holes = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join();
for (const [k, v] of Object.entries(SW)) {
  if (!v.trim()) bad.push(`empty: ${k}`);
  if (k !== k.trim() || /\s{2,}/.test(k)) bad.push(`key has stray spaces: "${k}"`);
  if (holes(k) !== holes(v)) bad.push(`placeholders differ: ${k}`);
  if (v === k && !["TIN", "VAT", "Msingi Accounting", "English", "Kiswahili", "Promise"].includes(k)) bad.push(`not translated: ${k}`);
}
assert.deepEqual(bad, [], "every entry is translated and consistent");
const upper = new Map<string, string>(); for (const k of Object.keys(SW)) { const u = k.toUpperCase(); const o = upper.get(u); if (o && o !== k && SW[o].toLowerCase() !== SW[k].toLowerCase()) bad.push(`caps clash: ${k} / ${o}`); upper.set(u, k); }
assert.deepEqual(bad, [], "no two entries differ only by capitals");

// ---- the navigation and page titles are all covered
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const labels = [...app.matchAll(/\["([a-z]+)","([^"]+)",[A-Za-z]+\]/g)].map(m => m[2]);
assert.ok(labels.length >= 35, "found the menu entries");
assert.deepEqual(labels.filter(l => SW[l] === undefined), [], "every menu entry has a Swahili name");
for (const g of ["WORKSPACE", "GENERAL LEDGER", "STOCK & SALES", "RECEIVABLES & PAYABLES", "MANAGEMENT"]) assert.notEqual(translateText(g, "sw"), g, `menu group ${g}`);

// ---- receipts
const base = { business: { name: "Duka la Juma", address: "Kariakoo", phone: "0712", tin: "123", footer: "Asante" }, number: "R-0001", date: "2026-12-06", time: "10:00", lines: [{ name: "Sukari 1kg", qty: "2", unitPrice: 3500, amount: 7000, discount: 500 }], total: 6500, vat: 991, net: 5509, vatRegistered: true, payment: "Cash", tendered: 10000, change: 3500, cashier: "Amina" };
const en = receiptText(base, 32), sw = receiptText(base, 32, tReceipt("sw"));
assert.match(en, /TOTAL \(TZS\)/); assert.match(en, /Change/); assert.equal(receiptText(base, 32, tReceipt("en")), en, "English receipts are exactly as before");
assert.match(sw, /JUMLA \(TZS\)/); assert.match(sw, /Chenji/); assert.match(sw, /Risiti R-0001/); assert.match(sw, /Imelipwa kwa Fedha taslim/); assert.match(sw, /Amehudumiwa na\s+Amina/); assert.match(sw, /Punguzo/);
assert.ok(sw.includes("Duka la Juma") && sw.includes("Sukari 1kg") && sw.includes("Asante"), "names, items and the footer are the business's own words");
assert.ok(sw.split("\n").every(l => l.length <= 32), "Swahili lines still fit a 58 mm printer");
assert.ok(receiptText(base, 48, tReceipt("sw")).split("\n").every(l => l.length <= 48), "and an 80 mm printer");
const pend = receiptText({ ...base, traPending: true }, 32, tReceipt("sw")); assert.match(pend.replace(/\s+/g, " "), /si risiti ya kifiskali ya TRA/, "a pending slip still says it is NOT a TRA receipt");
assert.doesNotMatch(sw, /KIFISKALI/, "no fiscal label unless a fiscal receipt exists");
const tra = receiptText({ ...base, tra: { receiptNo: "9", verificationCode: "ABC", verificationUrl: "https://v.example", fiscalTimestamp: "2026-12-06 10:00" } }, 48, tReceipt("sw")); assert.match(tra, /RISITI YA KIFISKALI YA TRA/); assert.match(tra, /Msimbo wa uthibitisho: ABC/);
assert.ok(Object.keys(SW_RECEIPT).every(k => typeof SW_RECEIPT[k] === "string"));
console.log("i18n tests passed");
