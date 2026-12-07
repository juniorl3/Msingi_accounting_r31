import assert from "node:assert/strict";
import { approvalNeeded, canReceive, checkApprover, checkDelivery, displayStatus, matchLine } from "../src/poControl.ts";
assert.equal(approvalNeeded(500, null), false, "approval off"); assert.equal(approvalNeeded(500, 500), false); assert.equal(approvalNeeded(501, 500), true); assert.equal(approvalNeeded(1, 0), true);
assert.match(checkApprover({ approverId: 1, approverRole: "manager", canApprove: true, creatorId: 1 })!, /cannot approve an order you created/);
assert.equal(checkApprover({ approverId: 1, approverRole: "owner", canApprove: true, creatorId: 1 }), null, "the owner may approve their own");
assert.equal(checkApprover({ approverId: 2, approverRole: "manager", canApprove: true, creatorId: 1 }), null);
assert.match(checkApprover({ approverId: 2, approverRole: "manager", canApprove: false, creatorId: 1 })!, /right to approve/); assert.match(checkApprover({ approverId: undefined, approverRole: undefined, canApprove: true, creatorId: 1 })!, /Sign in/);
assert.equal(displayStatus("draft", "open", false).label, "Draft"); assert.equal(displayStatus("pending", "open", false).key, "pending"); assert.equal(displayStatus("approved", "open", false).label, "Approved, not sent");
assert.equal(displayStatus("approved", "open", true).label, "Awaiting delivery"); assert.equal(displayStatus("approved", "partial", true).key, "partial"); assert.equal(displayStatus("approved", "received", true).key, "received");
assert.equal(displayStatus("rejected", "cancelled", false).label, "Rejected"); assert.equal(displayStatus("approved", "cancelled", true).label, "Cancelled");
assert.equal(canReceive("approved", "open"), true); assert.equal(canReceive("approved", "partial"), true); assert.equal(canReceive("pending", "open"), false); assert.equal(canReceive("draft", "open"), false); assert.equal(canReceive("approved", "received"), false);
// scenario A: partial delivery
assert.deepEqual(checkDelivery({ name: "Sugar", ordered: 100_000, alreadyAccepted: 0, accepted: 60_000, rejected: 0 }, false), { due: 100_000, excess: 0, problems: [] });
// scenario B: 100 delivered, 90 accepted, 10 rejected
assert.deepEqual(checkDelivery({ name: "Sugar", ordered: 100_000, alreadyAccepted: 0, accepted: 90_000, rejected: 10_000 }, false).problems, []);
// scenario C: 110 delivered against 100 ordered
const c = checkDelivery({ name: "Sugar", ordered: 100_000, alreadyAccepted: 0, accepted: 110_000, rejected: 0 }, false); assert.equal(c.excess, 10_000); assert.match(c.problems[0], /only 100 is still due/); assert.match(c.problems[0], /needs approval/);
assert.deepEqual(checkDelivery({ name: "Sugar", ordered: 100_000, alreadyAccepted: 0, accepted: 110_000, rejected: 0 }, true).problems, [], "approved");
assert.equal(checkDelivery({ name: "S", ordered: 100_000, alreadyAccepted: 60_000, accepted: 40_000, rejected: 0 }, false).problems.length, 0); assert.equal(checkDelivery({ name: "S", ordered: 100_000, alreadyAccepted: 60_000, accepted: 41_000, rejected: 0 }, false).excess, 1_000);
assert.equal(checkDelivery({ name: "S", ordered: 1000, alreadyAccepted: 0, accepted: 0, rejected: 0 }, false).problems.length, 1); assert.equal(checkDelivery({ name: "S", ordered: 1000, alreadyAccepted: 0, accepted: -1, rejected: 0 }, false).problems.length, 1);
// matching
const ok = matchLine({ name: "Rice", ordered: 100_000, accepted: 100_000, rejected: 0, orderedValue: 200_000, receivedValue: 200_000, unitCostOrdered: 2000 }); assert.deepEqual(ok.flags, []); assert.equal(ok.outstanding, 0);
const dear = matchLine({ name: "Rice", ordered: 100_000, accepted: 50_000, rejected: 5_000, orderedValue: 200_000, receivedValue: 130_000, unitCostOrdered: 2000 }); assert.equal(dear.outstanding, 50_000); assert.equal(dear.flags.length, 2); assert.match(dear.flags.join(), /above the order by 30%/); assert.match(dear.flags.join(), /rejected/);
assert.deepEqual(matchLine({ name: "R", ordered: 1000, accepted: 1000, rejected: 0, orderedValue: 2000, receivedValue: 2080, unitCostOrdered: 2000 }).flags, [], "within tolerance");
console.log("po control tests passed");
