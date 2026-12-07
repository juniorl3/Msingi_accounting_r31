// Advanced audit reports. PURE. Combines till/override actions and accounting events into one searchable feed, summarises by person,
// and applies fixed, explainable exception rules. It reports; it never changes or posts anything.
export type AuditEvent = { key: string; source: "till" | "system"; at: string; kind: string; area: string; userId: number | null; user: string; approverId: number | null; approver: string; ref: string; amount: number; text: string };

const AREA: Record<string, string> = { refund: "Sales", void: "Sales", discount: "Sales", drawer: "Cash", override_failed: "Security", login_failed: "Security", override: "Security", user: "Users", shift_open: "Cash", shift_close: "Cash", POST: "Ledger", REVERSE: "Ledger", PERIOD_LOCK: "Period", CLOSE_YEAR: "Period", REOPEN_YEAR: "Period", RECONCILE: "Reconciliation", RECONCILE_UNDO: "Reconciliation", STOCKTAKE: "Stock", BATCH: "Stock", TRANSFER: "Stock", FISCAL: "Fiscal", BACKUP: "System", LICENCE: "System", IMPORT: "Data", CREATE: "Records", UPDATE: "Records", DELETE: "Records", SHIFT: "Cash" };
export const areaOf = (kind: string) => AREA[kind] ?? "Other";
export const KIND_LABEL: Record<string, string> = { refund: "Refund", void: "Sale reversed", discount: "Discount", drawer: "No-sale drawer", override_failed: "Failed override", login_failed: "Failed sign-in", override: "Manager override", user: "User changed", shift_open: "Shift opened", shift_close: "Shift closed", POST: "Journal posted", REVERSE: "Journal reversed", PERIOD_LOCK: "Period lock", CLOSE_YEAR: "Year closed", REOPEN_YEAR: "Year reopened", RECONCILE: "Reconciled", RECONCILE_UNDO: "Reconciliation undone", STOCKTAKE: "Stock-take", BATCH: "Batch", TRANSFER: "Stock transfer", FISCAL: "Fiscal", BACKUP: "Backup", LICENCE: "Licence", IMPORT: "Import", CREATE: "Created", UPDATE: "Changed", DELETE: "Deleted", SHIFT: "Shift" };
export const labelOf = (k: string) => KIND_LABEL[k] ?? k;

export type Filter = { users?: number[]; kinds?: string[]; areas?: string[]; text?: string; minAmount?: number };
export function filterEvents(ev: AuditEvent[], f: Filter): AuditEvent[] {
  const t = (f.text ?? "").trim().toLowerCase();
  return ev.filter(e => (!f.users?.length || (e.userId !== null && f.users.includes(e.userId))) && (!f.kinds?.length || f.kinds.includes(e.kind)) && (!f.areas?.length || f.areas.includes(e.area)) && (!f.minAmount || Math.abs(e.amount) >= f.minAmount)
    && (!t || [e.user, e.approver, e.ref, e.text, labelOf(e.kind)].some(s => s.toLowerCase().includes(t))));
}

export type UserSummary = { userId: number | null; user: string; events: number; refunds: number; refundTotal: number; voids: number; voidTotal: number; discounts: number; discountTotal: number; drawers: number; failed: number; sensitive: number };
const SENSITIVE = new Set(["REVERSE", "PERIOD_LOCK", "CLOSE_YEAR", "REOPEN_YEAR", "RECONCILE_UNDO", "DELETE"]);
export const isSensitive = (kind: string) => SENSITIVE.has(kind);
export function summariseByUser(ev: AuditEvent[]): UserSummary[] {
  const m = new Map<string, UserSummary>();
  for (const e of ev) {
    const k = e.userId === null ? "—" : String(e.userId); let s = m.get(k);
    if (!s) { s = { userId: e.userId, user: e.user || "Unknown", events: 0, refunds: 0, refundTotal: 0, voids: 0, voidTotal: 0, discounts: 0, discountTotal: 0, drawers: 0, failed: 0, sensitive: 0 }; m.set(k, s); }
    s.events++;
    if (e.kind === "refund") { s.refunds++; s.refundTotal += Math.abs(e.amount); } else if (e.kind === "void") { s.voids++; s.voidTotal += Math.abs(e.amount); } else if (e.kind === "discount") { s.discounts++; s.discountTotal += Math.abs(e.amount); }
    else if (e.kind === "drawer") s.drawers++; else if (e.kind === "override_failed" || e.kind === "login_failed") s.failed++; if (isSensitive(e.kind)) s.sensitive++;
  }
  return [...m.values()].sort((a, b) => b.events - a.events || a.user.localeCompare(b.user));
}

export type ExceptionRules = { openHour: number; closeHour: number; bigAmount: number; shiftDifference: number; failedLimit: number; reversalLimit: number };
export const DEFAULT_RULES: ExceptionRules = { openHour: 7, closeHour: 21, bigAmount: 100_000, shiftDifference: 5_000, failedLimit: 3, reversalLimit: 5 };
export type Exception = { rule: string; severity: "high" | "medium" | "low"; title: string; why: string; events: AuditEvent[] };
const hourOf = (at: string) => Number(at.slice(11, 13));
const TILL = new Set(["refund", "void", "discount", "drawer", "shift_close"]);
/** Fixed rules, each stating why it fired. Times are local. A flag is a prompt to look, not a finding of wrongdoing. */
export function findExceptions(ev: AuditEvent[], rules: ExceptionRules = DEFAULT_RULES): Exception[] {
  const out: Exception[] = [], nm = (e: AuditEvent) => e.user || "Unknown";
  const money = (n: number) => `TZS ${Math.abs(n).toLocaleString("en-US")}`;
  const after = ev.filter(e => e.at.length >= 13 && (hourOf(e.at) < rules.openHour || hourOf(e.at) >= rules.closeHour) && (TILL.has(e.kind) || SENSITIVE.has(e.kind) || e.kind === "POST"));
  if (after.length) out.push({ rule: "after_hours", severity: after.some(e => SENSITIVE.has(e.kind) || e.kind === "void" || e.kind === "refund") ? "high" : "medium", title: `${after.length} action${after.length === 1 ? "" : "s"} outside ${rules.openHour}:00 to ${rules.closeHour}:00`, why: `Refunds, reversals, drawer openings, journals and period changes made outside normal trading hours.`, events: after });
  const big = ev.filter(e => (e.kind === "void" || e.kind === "refund") && Math.abs(e.amount) >= rules.bigAmount);
  if (big.length) out.push({ rule: "large_reversal", severity: "high", title: `${big.length} large refund${big.length === 1 ? "" : "s"} or reversed sale${big.length === 1 ? "" : "s"} (${money(big.reduce((s, e) => s + Math.abs(e.amount), 0))})`, why: `Each is ${money(rules.bigAmount)} or more.`, events: big });
  const selfApproved = ev.filter(e => e.approverId !== null && e.approverId === e.userId && TILL.has(e.kind));
  if (selfApproved.length) out.push({ rule: "self_approved", severity: "medium", title: `${selfApproved.length} action${selfApproved.length === 1 ? "" : "s"} approved by the same person who did it`, why: `An approver can be the actor when a manager works the till, but these are worth a second look.`, events: selfApproved });
  const byUser = new Map<string, AuditEvent[]>(); for (const e of ev) if (e.kind === "void" || e.kind === "refund") { const k = `${e.userId}`; byUser.set(k, [...(byUser.get(k) ?? []), e]); }
  for (const list of byUser.values()) if (list.length >= rules.reversalLimit) out.push({ rule: "frequent_reversals", severity: "medium", title: `${nm(list[0])}: ${list.length} refunds and reversed sales in this period`, why: `${rules.reversalLimit} or more by one person.`, events: list });
  const fails = new Map<string, AuditEvent[]>(); for (const e of ev) if (e.kind === "override_failed") { const k = `${e.userId}|${e.at.slice(0, 10)}`; fails.set(k, [...(fails.get(k) ?? []), e]); }
  for (const list of fails.values()) if (list.length >= rules.failedLimit) out.push({ rule: "failed_overrides", severity: "high", title: `${nm(list[0])}: ${list.length} failed manager overrides on ${list[0].at.slice(0, 10)}`, why: `${rules.failedLimit} or more wrong override attempts in one day may mean someone is guessing a PIN.`, events: list });
  const lf = new Map<string, AuditEvent[]>(); for (const e of ev) if (e.kind === "login_failed") { const k = `${e.userId}|${e.at.slice(0, 10)}`; lf.set(k, [...(lf.get(k) ?? []), e]); }
  for (const list of lf.values()) if (list.length >= rules.failedLimit) out.push({ rule: "failed_signins", severity: "medium", title: `${nm(list[0])}: ${list.length} failed sign-ins on ${list[0].at.slice(0, 10)}`, why: `${rules.failedLimit} or more wrong passwords in a day. The account locks after repeated failures.`, events: list });
  const diff = ev.filter(e => e.kind === "shift_close" && Math.abs(e.amount) >= rules.shiftDifference);
  if (diff.length) out.push({ rule: "shift_difference", severity: "medium", title: `${diff.length} shift${diff.length === 1 ? "" : "s"} closed with a cash difference of ${money(rules.shiftDifference)} or more`, why: `Counted cash differed from expected cash.`, events: diff });
  const period = ev.filter(e => ["PERIOD_LOCK", "CLOSE_YEAR", "REOPEN_YEAR", "RECONCILE_UNDO", "DELETE"].includes(e.kind));
  if (period.length) out.push({ rule: "sensitive_changes", severity: "low", title: `${period.length} period, year-end, reconciliation or delete action${period.length === 1 ? "" : "s"}`, why: `These change what the books can show, so they are always listed.`, events: period });
  const rev = ev.filter(e => e.kind === "REVERSE");
  if (rev.length) out.push({ rule: "journal_reversals", severity: rev.length >= rules.reversalLimit ? "medium" : "low", title: `${rev.length} journal${rev.length === 1 ? "" : "s"} reversed`, why: `Reversals leave the original in the books and mark it reversed.`, events: rev });
  const rank = { high: 0, medium: 1, low: 2 }; return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function eventsCsv(ev: AuditEvent[]): string {
  const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
  return "﻿" + [["Time", "Area", "Event", "User", "Approver", "Reference", "Amount", "Details"], ...ev.map(e => [e.at, e.area, labelOf(e.kind), e.user, e.approver, e.ref, e.amount, e.text])].map(r => r.map(q).join(",")).join("\r\n");
}
/** A readable one-line summary of an audit_log JSON details string. */
export function describeDetails(entity: string, id: string, details: string): string {
  try { const o = JSON.parse(details) as Record<string, unknown>; const parts = Object.entries(o).filter(([k, v]) => k !== "by" && v !== null && typeof v !== "object").slice(0, 5).map(([k, v]) => `${k}: ${v}`); return `${entity.replace(/_/g, " ")} #${id}${parts.length ? " · " + parts.join(", ") : ""}`; }
  catch { return `${entity.replace(/_/g, " ")} #${id} · ${details.slice(0, 100)}`; }
}
export function byOf(details: string): number | null { try { const o = JSON.parse(details) as Record<string, unknown>; const b = o.by ?? o.userId ?? o.user_id; return typeof b === "number" ? b : null; } catch { return null; } }
