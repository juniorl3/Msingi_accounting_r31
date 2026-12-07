// Runs the real DigiTax adapter against the DigiTax SANDBOX from a developer PC and prints what to confirm with DigiTax.
// Usage (PowerShell):  $env:DIGITAX_API_KEY="<sandbox key>"; $env:SANDBOX_KEY_CONFIRMED="yes"; node --experimental-strip-types tools/digitax-sandbox-check.mjs
// The key is read from the environment, used for this run only, and never written to disk. Use a SANDBOX key: this sends real API calls.
import { createDigitaxProvider } from "../src/digitaxAdapter.ts";
const key = process.env.DIGITAX_API_KEY;
if (!key || process.env.SANDBOX_KEY_CONFIRMED !== "yes") { console.error("Set DIGITAX_API_KEY to a SANDBOX key and SANDBOX_KEY_CONFIRMED=yes."); process.exit(2); }
const BASE = "https://api.digitax.tech/tz/v1";
const send = async ({ method, path, query, body }) => {
  const u = new URL(BASE + path); for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, String(v));
  const r = await fetch(u, { method, redirect: "manual", signal: AbortSignal.timeout(20000), headers: { "X-API-Key": key, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let b; try { b = await r.json(); } catch { b = null; } return { status: r.status, body: b };
};
const mem = new Map(); const ids = { get: async k => mem.get(k) ?? null, set: async (k, v) => { mem.set(k, v); } };
const p = createDigitaxProvider(send, ids);
const cfg = { provider: "digitax", environment: "sandbox", businessName: process.env.BUSINESS_NAME ?? "Sandbox test", tin: process.env.TIN ?? "123-456-789", vrn: "", vfdSerial: process.env.VFD_SERIAL ?? "SANDBOX", offlinePolicy: "block", offlineApproved: false, maxPendingHours: 24 };
const taxCodes = { standard: "STANDARD", zero: "ZERO_RATED", exempt: "EXEMPTED", none: "EXEMPTED", "pay:Bank": process.env.BANK_PAY_TYPE ?? "CCARD" };
const today = new Date().toISOString().slice(0, 10);
const mkSale = (net, vatPct, treatment, method = "cash") => { const vat = Math.round(net * vatPct / 100), gross = net + vat;
  return { reference: "x", date: today, vatRegistered: vatPct > 0, vatRatePercent: vatPct, payment: method, totals: { net, vat, gross }, payments: [{ method, amount: gross }],
    lines: [{ item: "Sandbox rice 1kg", code: "SBX-RICE", qtyMilli: 1000, discountTzs: 0, netTzs: net, vatTzs: vat, grossTzs: gross, vatTreatment: treatment }] }; };
const ref = "MSG-9" + String(Date.now()).slice(-7);
const results = []; const note = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " - " + detail : ""}`); };
try {
  const t = await p.testConnection?.(cfg); note("connection and key accepted", !!t?.ok, t?.message);
  const first = await p.submit({ reference: ref, sale: mkSale(10000, 18, "standard"), config: cfg, taxCodes });
  note("sale accepted with receipt no, verification code, https URL, timestamp", first.kind === "accepted" && !!first.receiptNo && !!first.verificationCode && /^https:/.test(first.verificationUrl) && !!first.fiscalTimestamp, JSON.stringify({ ...first, raw: undefined }));
  const q = await p.query(ref, today); note("query by reference returns the same receipt", q.kind === "accepted" && first.kind === "accepted" && q.receiptNo === first.receiptNo);
  const again = await p.submit({ reference: ref, sale: mkSale(10000, 18, "standard"), config: cfg, taxCodes });
  note("sending the same reference again does NOT create a second receipt (409 path)", again.kind === "accepted" && first.kind === "accepted" && again.receiptNo === first.receiptNo);
  const none = await p.query("MSG-90000000", today); note("an unknown reference reports not_found", none.kind === "not_found");
  for (const [label, s, tr] of [["zero-rated sale", mkSale(5000, 0, "zero"), "zero"], ["exempt sale", mkSale(5000, 0, "exempt"), "exempt"], ["sale paid by Bank (check mapping)", mkSale(5000, 18, "standard", "Bank"), "standard"]]) {
    const o = await p.submit({ reference: "MSG-9" + String(Date.now()).slice(-7) + tr[0], sale: s, config: cfg, taxCodes }); note(label, o.kind === "accepted", o.kind === "rejected" ? o.reason : o.kind);
  }
  const odd = mkSale(1001, 18, "standard"); const o2 = await p.submit({ reference: "MSG-9" + String(Date.now()).slice(-7) + "r", sale: odd, config: cfg, taxCodes }); note("rounding: odd amount accepted without a 1-shilling mismatch", o2.kind === "accepted", o2.kind === "rejected" ? o2.reason : "");
  console.log("\nPrint the receipt for the first sale and compare with DigiTax's required fields; scan its QR with the TRA verification page.");
} catch (e) { note("run completed", false, String(e?.message ?? e).replace(key, "***")); }
process.exit(results.every(r => r.ok) ? 0 : 1);
