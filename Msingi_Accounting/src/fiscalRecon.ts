// Pure reconciliation rules: compares what Msingi sold with what the fiscal queue and provider say. No database, no network.
import type { FiscalTxStatus } from "./fiscalCore.ts";
import { hoursSince } from "./fiscalCore.ts";

export type ReconRow = { eventId: number; voided: boolean; hasQueuePayload: boolean; status: FiscalTxStatus | null; hasReceipt: boolean; updatedAt: string | null };
export type IssueKind = "missing_record" | "stuck" | "rejected" | "voided_but_fiscalised" | "receipt_mismatch";
export type Issue = { eventId: number; kind: IssueKind; message: string };

export const ISSUE_ADVICE: Record<IssueKind, string> = {
  missing_record: "The sale was recorded but never queued for fiscalisation. Reconcile queues it.",
  stuck: "Sent but no answer for too long. Press Reconcile to ask the provider; if it keeps failing, contact the provider.",
  rejected: "The provider refused this sale. The owner must review the reason and authorise a correction.",
  voided_but_fiscalised: "This sale has a TRA receipt but was voided in Msingi. Issue a credit note or cancellation with the provider; Msingi cannot undo a fiscal receipt.",
  receipt_mismatch: "Status and stored receipt disagree. Do not print; contact support with this sale number.",
};

export function classify(rows: ReconRow[], now: Date, maxHours: number): Issue[] {
  const out: Issue[] = [];
  for (const r of rows) {
    const add = (kind: IssueKind) => out.push({ eventId: r.eventId, kind, message: ISSUE_ADVICE[kind] });
    if (r.voided) { if (r.status === "fiscalized") add("voided_but_fiscalised"); continue; } // a voided, never-sent sale needs nothing
    if (!r.status) { if (r.hasQueuePayload) add("missing_record"); continue; }
    if ((r.status === "fiscalized") !== r.hasReceipt) add("receipt_mismatch");
    else if (r.status === "rejected") add("rejected");
    else if ((r.status === "pending" || r.status === "unknown" || r.status === "not_submitted") && r.updatedAt && hoursSince(r.updatedAt, now) > maxHours) add("stuck");
  }
  return out;
}

export type ReconReport = { checked: number; queuedMissing: number; asked: number; nowFiscalised: number; issues: Issue[]; at: string };
