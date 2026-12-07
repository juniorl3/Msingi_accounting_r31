// Purchase order control. PURE. A PO is an order awaiting delivery, never stock. These rules decide approval, receiving and matching.
export type Stage = "draft" | "pending" | "approved" | "rejected";
export const STAGE_LABEL: Record<Stage, string> = { draft: "Draft", pending: "Pending approval", approved: "Approved", rejected: "Rejected" };

/** Orders above the limit need a second person to approve them. limit null = approval is switched off (every order is approved when created). */
export const approvalNeeded = (value: number, limit: number | null) => limit !== null && value > limit;
/** Nobody approves their own order, except the owner. The approver must hold the approve right. */
export function checkApprover(p: { approverId: number | undefined; approverRole: string | undefined; canApprove: boolean; creatorId: number | null }): string | null {
  if (p.approverId === undefined) return "Sign in to approve an order.";
  if (!p.canApprove) return "You do not have the right to approve purchase orders.";
  if (p.creatorId !== null && p.creatorId === p.approverId && p.approverRole !== "owner") return "You cannot approve an order you created. Ask another approver.";
  return null;
}
export type OrderStatus = "open" | "partial" | "received" | "cancelled";
/** What a person sees for the order: where it is in approval, then where it is in delivery. */
export function displayStatus(stage: Stage, status: OrderStatus, sent: boolean): { key: string; label: string } {
  if (status === "cancelled") return stage === "rejected" ? { key: "rejected", label: "Rejected" } : { key: "cancelled", label: "Cancelled" };
  if (stage === "draft") return { key: "draft", label: "Draft" };
  if (stage === "pending") return { key: "pending", label: "Pending approval" };
  if (status === "received") return { key: "received", label: "Fully received" };
  if (status === "partial") return { key: "partial", label: "Part received" };
  return sent ? { key: "sent", label: "Awaiting delivery" } : { key: "approved", label: "Approved, not sent" };
}
export const canReceive = (stage: Stage, status: OrderStatus) => stage === "approved" && (status === "open" || status === "partial");

export type DeliveryLine = { name: string; ordered: number; alreadyAccepted: number; accepted: number; rejected: number };
export type DeliveryCheck = { due: number; excess: number; problems: string[] };
/** accepted = what goes into stock now; rejected = delivered but refused (recorded, never stocked). Over-delivery needs an authorised approval. */
export function checkDelivery(l: DeliveryLine, excessApproved: boolean): DeliveryCheck {
  const due = Math.max(0, l.ordered - l.alreadyAccepted), excess = Math.max(0, l.accepted - due), problems: string[] = [];
  if (!Number.isSafeInteger(l.accepted) || l.accepted < 0 || !Number.isSafeInteger(l.rejected) || l.rejected < 0) problems.push(`${l.name}: enter valid quantities.`);
  else if (l.accepted + l.rejected === 0) problems.push(`${l.name}: enter what was accepted or rejected.`);
  if (excess > 0 && !excessApproved) problems.push(`${l.name}: only ${due / 1000} is still due on this order. Accepting ${excess / 1000} more needs approval from someone allowed to approve purchases.`);
  return { due, excess, problems };
}

/** Cost before VAT from the amount typed at receipt. Orders are priced before VAT, so prices are only comparable on this basis. */
export function netOfEntered(total: number, treatment: string | null, ratePct: number | null, includesVat: boolean | null): number {
  if (treatment !== "standard" || !ratePct || includesVat === false) return total;
  return Math.round(total * 100 / (100 + ratePct));
}
export type MatchInput = { name: string; ordered: number; accepted: number; rejected: number; orderedValue: number; receivedValue: number; unitCostOrdered: number };
export type MatchRow = MatchInput & { outstanding: number; flags: string[] };
/** Three-way view of one order line: ordered (PO) against accepted (GRN) against what was charged. Flags are prompts to check, not errors. */
export function matchLine(l: MatchInput, tolerancePct = 5): MatchRow {
  const flags: string[] = [], outstanding = Math.max(0, l.ordered - l.accepted);
  if (l.accepted > l.ordered) flags.push("More accepted than ordered");
  if (l.rejected > 0) flags.push("Goods rejected");
  if (l.accepted > 0 && l.unitCostOrdered > 0) {
    const perUnitPaid = l.receivedValue / (l.accepted / 1000), diff = (perUnitPaid - l.unitCostOrdered) / l.unitCostOrdered * 100;
    if (Math.abs(diff) > tolerancePct) flags.push(`Price ${diff > 0 ? "above" : "below"} the order by ${Math.abs(Math.round(diff))}% (compared before VAT)`);
  }
  return { ...l, outstanding, flags };
}
