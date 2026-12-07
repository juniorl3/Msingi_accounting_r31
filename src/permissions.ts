// Roles and permissions. Pure (no imports).
export const PERMS = ["sell", "discount", "refund", "void", "drawer", "stock", "stockview", "reports", "accounting", "invoicing", "books", "requisition", "purchasing", "po_send", "po_approve", "receiving", "receipt_approve", "direct_receipt", "verifybills", "cashsend", "cashconfirm", "users", "viewall"] as const;
export type Perm = (typeof PERMS)[number];
export type Role = "owner" | "manager" | "cashier" | "accountant";
export const ROLES: Role[] = ["owner", "manager", "cashier", "accountant"];
export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", manager: "Manager", cashier: "Cashier", accountant: "Accountant (view all reports, read-only)" };

export const PERM_LABEL: Record<Perm, string> = {
  sell: "Make sales", discount: "Give discounts", refund: "Refund sales", void: "Reverse (void) sales and stock entries",
  drawer: "Open the cash drawer without a sale", stock: "Items and stock", stockview: "See stock levels only (no costs, no changes)", reports: "Cashier reports and shifts of others", accounting: "Accounting, payroll, tax and settings", invoicing: "Issue sales invoices and receive customer payments", books: "Suppliers, supplier bills, aging reports and the general ledger", requisition: "Raise purchase requests (what we need to buy and why)", purchasing: "Prepare, amend and cancel purchase orders", po_send: "Print and send approved purchase orders to suppliers", receipt_approve: "Approve receiving differences: extra stock and invoice price differences", direct_receipt: "Receive goods with no purchase order (separately authorised)", receiving: "Receive goods and confirm goods received notes (storekeeper)", po_approve: "Approve purchase orders (never your own)", verifybills: "Verify supplier invoices against goods received", cashsend: "Send cash to the bank and take cash out of the bank", cashconfirm: "Confirm that cash sent to the bank was deposited (slip number)", users: "Manage users", viewall: "View all reports (read-only)",
};
/** What each role starts with. Owners always have everything; for managers and cashiers the owner can tick or untick each one. */
export const ROLE_DEFAULT: Record<Role, Perm[]> = {
  owner: [...PERMS],
  manager: ["sell", "discount", "refund", "void", "drawer", "stock", "reports", "invoicing", "books", "requisition", "purchasing", "po_send", "po_approve", "receipt_approve", "cashsend", "cashconfirm"],
  cashier: ["sell"],
  accountant: ["reports", "viewall"],
};
/** Ready-made sets of permissions for the jobs in the purchasing flow. Choosing one in Users fills in the role and the ticks; the owner can still change them. The person is always recorded by name, so one employee can hold several jobs without losing track of who did what. */
export type JobRole = { key: string; label: string; role: "manager" | "cashier"; does: string; mustNot: string; perms: Perm[] };
export const JOB_ROLES: JobRole[] = [
  { key: "requester", label: "Purchase Requester", role: "cashier", does: "Raises purchase requests: item, quantity, reason and required date.", mustNot: "Approve or change purchase orders.", perms: ["requisition", "stockview"] },
  { key: "store_manager", label: "Store Manager", role: "manager", does: "Reviews requests and stock, prepares purchase orders, monitors what is outstanding, approves receiving differences.", mustNot: "Approve their own purchase orders.", perms: ["stock", "reports", "requisition", "purchasing", "receipt_approve", "cashsend"] },
  { key: "approver", label: "Approving Manager / Director", role: "manager", does: "Approves, rejects or returns purchase orders; approves receiving differences.", mustNot: "Approve an order they prepared themselves.", perms: ["reports", "stockview", "purchasing", "po_approve", "receipt_approve"] },
  { key: "procurement", label: "Procurement Officer", role: "cashier", does: "Prints and sends approved orders, tracks delivery, amends orders under control.", mustNot: "Change an approved order without a revision and, where required, new approval.", perms: ["requisition", "stockview", "purchasing", "po_send", "reports"] },
  { key: "storekeeper", label: "Storekeeper / Receiving Officer", role: "cashier", does: "Counts and inspects deliveries; records accepted and rejected quantities.", mustNot: "Increase an order or approve extra delivery.", perms: ["requisition", "stockview", "receiving"] },
  { key: "ap_accountant", label: "Accountant (accounts payable)", role: "manager", does: "Matches purchase order, goods received and supplier invoice; records the liability and pays the supplier.", mustNot: "Record undelivered goods as received.", perms: ["reports", "books", "verifybills", "cashconfirm"] },
];
export const ROLE_DISCOUNT_LIMIT: Record<Role, number> = { owner: 100, manager: 20, cashier: 0, accountant: 0 };

export type AppUser = { id: number; name: string; username: string; role: Role; perms: Perm[]; discountLimitPct: number; active: boolean; /** The named role this person was given (see Users > Roles); null/absent = rights set for this person alone. */ roleId?: number | null; roleName?: string };
/** A read-only role can only ever hold these rights: they open pages and reports, they change nothing. Everything else is refused in the database layer. */
export const VIEW_PERMS: Perm[] = ["reports", "viewall", "stockview"];
export const viewOnlyPerms = (p: readonly Perm[]): Perm[] => PERMS.filter(x => VIEW_PERMS.includes(x) && p.includes(x));
/** A named role the owner defines. Changing it changes every person who holds it. */
export type RoleDef = { id: number; name: string; description: string; perms: Perm[]; discountLimitPct: number; viewOnly: boolean; builtin: boolean; active: boolean; users: number };
export function checkRole(r: { name: string; perms: readonly Perm[]; discountLimitPct: number; viewOnly: boolean }): string | null {
  const n = r.name.trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 40) return "Enter a role name of 2 to 40 characters.";
  if (!Number.isInteger(r.discountLimitPct) || r.discountLimitPct < 0 || r.discountLimitPct > 100) return "The discount limit is a whole percentage from 0 to 100.";
  if (r.viewOnly && !viewOnlyPerms(r.perms).length) return "A read-only role needs at least one view right (reports, all reports or stock levels).";
  if (!r.viewOnly && r.perms.includes("users")) return "Managing users is only for the owner.";
  return null;
}

export const hasPerm = (u: Pick<AppUser, "role" | "perms">, p: Perm) => u.role === "owner" || u.perms.includes(p);
/** May this user give a discount that is `pct` percent of the sale (0 to 100)? */
export const canDiscount = (u: AppUser, pct: number) => u.active && hasPerm(u, "discount") && (u.role === "owner" || pct <= u.discountLimitPct);

export function parsePerms(json: string): Perm[] {
  try { const a = JSON.parse(json); return Array.isArray(a) ? PERMS.filter(p => a.includes(p)) : []; } catch { return []; }
}

export type PageKey = string;
/** Which permission opens each page. Pages not listed need "accounting". */
export const PAGE_PERM: Record<string, Perm> = { sale: "sell", shift: "sell", items: "stock", stock: "stock", purchases: "stock", requisitions: "requisition", stocktake: "stock", stocklevels: "stockview", batches: "stock", locations: "stock", invoices: "invoicing", customers: "invoicing", suppliers: "books", bills: "books", aging: "books", ledger: "books", acctools: "reports", cashbank: "cashsend", salesrep: "reports", cashreports: "reports", users: "users" };
export const pagePerm = (page: PageKey): Perm => PAGE_PERM[page] ?? "accounting";
/** Report pages a "view all reports" user may open. Settings, users, TRA fiscalisation, sales, items, purchasing and invoices are never in this list (invoices open with the invoicing permission). */
export const REPORT_PAGES = ["dashboard", "transactions", "accounts", "journals", "ledger", "trial", "audit", "acctools", "salesrep", "cashreports", "stock", "aging", "reconcile", "reports", "compare", "batches", "locations", "auditplus", "stocklevels", "cashbank", "purchases", "insights", "taxes", "vat", "payroll", "employees"];
/** Pages that several jobs need: the Purchasing page opens for anyone who prepares, approves, sends, receives or verifies; requests open for anyone who may raise one. */
export const PAGE_ANY: Record<string, Perm[]> = { purchases: ["stock", "purchasing", "po_send", "po_approve", "receiving", "receipt_approve", "verifybills"], requisitions: ["requisition", "purchasing"], stocklevels: ["stock"], cashbank: ["cashconfirm"] };
export const canOpenPage = (u: Pick<AppUser, "role" | "perms">, page: PageKey) => hasPerm(u, pagePerm(page)) || (PAGE_ANY[page] ?? []).some(p => hasPerm(u, p)) || (REPORT_PAGES.includes(page) && hasPerm(u, "viewall"));
/** An accountant can look but never change anything: enforced in the database layer (db.ts setViewOnly), not only by hiding buttons. */
export const isViewOnly = (u: Pick<AppUser, "role">) => u.role === "accountant";
/** The first page a user should land on after signing in. */
export const homePage = (u: Pick<AppUser, "role" | "perms">): PageKey => (hasPerm(u, "accounting") || hasPerm(u, "viewall") ? "dashboard" : hasPerm(u, "sell") ? "sale" : hasPerm(u, "stock") ? "stock" : hasPerm(u, "receiving") || hasPerm(u, "purchasing") || hasPerm(u, "po_approve") || hasPerm(u, "po_send") || hasPerm(u, "verifybills") ? "purchases" : hasPerm(u, "requisition") ? "requisitions" : hasPerm(u, "reports") ? "cashreports" : "shift");
