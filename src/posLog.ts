// POS accountability: who did what. Schema, and the action log used for the refund / void / discount audit trail.
import { db } from "./db";
import type { Conn } from "./db";
import { suggestUsername } from "./pinLogic.ts";
import { JOB_ROLES, ROLE_DEFAULT } from "./permissions.ts";

/** The signed-in user performing an action, plus the manager who approved it when an override PIN was used. */
export type Actor = { userId: number; approverId?: number; shiftId?: number | null };
export type ActionKind = "sale" | "discount" | "refund" | "void" | "override" | "override_failed" | "shift_open" | "shift_close" | "login" | "login_failed" | "user" | "drawer";

export async function initialisePos() {
  const d = await db();
  await d.execute(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','manager','cashier')),perms TEXT NOT NULL DEFAULT '[]',discount_limit_pct INTEGER NOT NULL DEFAULT 0 CHECK(discount_limit_pct BETWEEN 0 AND 100),pin_salt TEXT NOT NULL,pin_hash TEXT NOT NULL,is_active INTEGER NOT NULL DEFAULT 1,failed_count INTEGER NOT NULL DEFAULT 0,locked_until INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_name ON users(name COLLATE NOCASE)");
  // v0.11: sign in by username. Existing users get one made from their name (Juma Hassan -> juma.hassan); the owner can change it in Users.
  if (!(await d.select<Array<{ name: string }>>("PRAGMA table_info(users)")).some(c => c.name === "username")) {
    await d.execute("ALTER TABLE users ADD COLUMN username TEXT");
    const used = new Set<string>();
    for (const r of await d.select<Array<{ id: number; name: string }>>("SELECT id,name FROM users ORDER BY id")) {
      let u = suggestUsername(r.name);
      while (used.has(u)) u = `${u.slice(0, 26)}${r.id}`;
      used.add(u);
      await d.execute("UPDATE users SET username=? WHERE id=?", [u, r.id]);
    }
  }
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users(username COLLATE NOCASE)");
  // Named roles the owner can define and assign (Users > Roles). A person's stored rights are a copy of their role's; saving a role refreshes everyone who holds it.
  await d.execute(`CREATE TABLE IF NOT EXISTS access_roles(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',perms TEXT NOT NULL DEFAULT '[]',discount_limit_pct INTEGER NOT NULL DEFAULT 0 CHECK(discount_limit_pct BETWEEN 0 AND 100),view_only INTEGER NOT NULL DEFAULT 0,is_builtin INTEGER NOT NULL DEFAULT 0,is_active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_access_roles_name ON access_roles(name COLLATE NOCASE)");
  if (!(await d.select<Array<{ name: string }>>("PRAGMA table_info(users)")).some(c => c.name === "role_id")) await d.execute("ALTER TABLE users ADD COLUMN role_id INTEGER");
  // Permissions added to managers in later versions. Each is granted to EXISTING managers once (flag in settings); after that the owner's choice sticks.
  for (const [flag, perm] of [["perm_invoicing_granted", "invoicing"], ["perm_books_granted", "books"], ["perm_purchasing_granted", "purchasing"], ["perm_po_approve_granted", "po_approve"], ["perm_receiving_granted", "receiving"], ["perm_requisition_granted", "requisition"], ["perm_po_send_granted", "po_send"], ["perm_receipt_approve_granted", "receipt_approve"], ["perm_direct_receipt_granted", "direct_receipt"], ["perm_cashsend_granted", "cashsend"], ["perm_cashconfirm_granted", "cashconfirm"]] as const) {
    if ((await d.select<Array<{ n: number }>>("SELECT COUNT(*) n FROM settings WHERE key=?", [flag]))[0].n) continue;
    for (const r of await d.select<Array<{ id: number; perms: string }>>("SELECT id,perms FROM users WHERE role='manager'")) {
      let a: unknown[] = []; try { const j = JSON.parse(r.perms); if (Array.isArray(j)) a = j; } catch { /* treated as empty */ }
      if (a.includes("@accountant") || a.includes(perm)) continue; // accountants are view-only; they never get it
      await d.execute("UPDATE users SET perms=? WHERE id=?", [JSON.stringify([...a, perm]), r.id]);
    }
    await d.execute("INSERT INTO settings(key,value) VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value=excluded.value", [flag]);
  }
  // First run with roles: ready-made roles the owner can edit or delete, and existing people whose rights match one exactly are linked to it (others keep their own custom rights).
  if (!(await d.select<Array<{ n: number }>>("SELECT COUNT(*) n FROM settings WHERE key='roles_seeded'"))[0].n) {
    const presets: Array<{ name: string; description: string; perms: string[]; limit: number; viewOnly: number }> = [
      { name: "Manager", description: "Sells, gives discounts, manages stock, invoices, purchasing and approvals.", perms: ROLE_DEFAULT.manager, limit: 20, viewOnly: 0 },
      { name: "Cashier", description: "Makes sales at the till.", perms: ROLE_DEFAULT.cashier, limit: 0, viewOnly: 0 },
      { name: "Accountant (read-only)", description: "Opens every report and filters, prints and exports them. Changes nothing.", perms: ROLE_DEFAULT.accountant, limit: 0, viewOnly: 1 },
      { name: "Stock viewer (read-only)", description: "Sees stock levels only: no costs, no changes.", perms: ["stockview"], limit: 0, viewOnly: 1 },
      ...JOB_ROLES.map(j => ({ name: j.label, description: `${j.does} Must not: ${j.mustNot}`, perms: j.perms as string[], limit: 0, viewOnly: 0 })),
    ];
    for (const r of presets) await d.execute("INSERT OR IGNORE INTO access_roles(name,description,perms,discount_limit_pct,view_only,is_builtin) VALUES(?,?,?,?,?,1)", [r.name, r.description, JSON.stringify(r.perms), r.limit, r.viewOnly]);
    const roleId = async (n: string) => Number((await d.select<Array<{ id: number }>>("SELECT id FROM access_roles WHERE name=?", [n]))[0]?.id ?? 0);
    const same = (a: unknown[], b: string[]) => a.length === b.length && b.every(x => a.includes(x));
    for (const u of await d.select<Array<{ id: number; role: string; perms: string; discount_limit_pct: number }>>("SELECT id,role,perms,discount_limit_pct FROM users WHERE role<>'owner' AND role_id IS NULL")) {
      let a: unknown[] = []; try { const j = JSON.parse(u.perms); if (Array.isArray(j)) a = j; } catch { /* custom */ }
      const target = a.includes("@accountant") ? "Accountant (read-only)" : u.role === "manager" && same(a, ROLE_DEFAULT.manager) && Number(u.discount_limit_pct) === 20 ? "Manager" : u.role === "cashier" && same(a, ROLE_DEFAULT.cashier) && Number(u.discount_limit_pct) === 0 ? "Cashier" : "";
      if (target && await roleId(target)) await d.execute("UPDATE users SET role_id=? WHERE id=?", [await roleId(target), u.id]);
    }
    await d.execute("INSERT INTO settings(key,value) VALUES('roles_seeded','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  }
  await d.execute(`CREATE TABLE IF NOT EXISTS shifts(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER NOT NULL,user_id INTEGER NOT NULL REFERENCES users(id),opened_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),opening_float INTEGER NOT NULL CHECK(opening_float>=0),closed_at TEXT,closed_by INTEGER REFERENCES users(id),counted_cash INTEGER,expected_cash INTEGER,variance INTEGER,note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')))`);
  await d.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_shift_one_open ON shifts(business_id,user_id) WHERE status='open'");
  await d.execute(`CREATE TABLE IF NOT EXISTS sale_meta(event_id INTEGER PRIMARY KEY REFERENCES stock_events(id),user_id INTEGER NOT NULL REFERENCES users(id),approver_id INTEGER REFERENCES users(id),shift_id INTEGER REFERENCES shifts(id),discount_tzs INTEGER NOT NULL DEFAULT 0,discount_reason TEXT NOT NULL DEFAULT '')`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_sale_meta_shift ON sale_meta(shift_id)");
  await d.execute(`CREATE TABLE IF NOT EXISTS pos_actions(id INTEGER PRIMARY KEY AUTOINCREMENT,business_id INTEGER,kind TEXT NOT NULL,user_id INTEGER,approver_id INTEGER,shift_id INTEGER,event_id INTEGER,amount_tzs INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '',day TEXT NOT NULL DEFAULT (date('now','localtime')),at TEXT NOT NULL DEFAULT (datetime('now','localtime')))`);
  await d.execute("CREATE INDEX IF NOT EXISTS idx_pos_actions_day ON pos_actions(day,kind)");
  await d.execute("CREATE INDEX IF NOT EXISTS idx_pos_actions_user ON pos_actions(user_id)");
}

export type ActionInput = { businessId?: number; kind: ActionKind; userId?: number | null; approverId?: number | null; shiftId?: number | null; eventId?: number | null; amount?: number; reason?: string; detail?: unknown };
/** Writes one row of the action log. Pass the transaction `tx` when inside withTransaction() so it commits or rolls back with the sale. */
export async function recordAction(c: Conn, a: ActionInput) {
  await c.execute("INSERT INTO pos_actions(business_id,kind,user_id,approver_id,shift_id,event_id,amount_tzs,reason,detail) VALUES(?,?,?,?,?,?,?,?,?)",
    [a.businessId ?? null, a.kind, a.userId ?? null, a.approverId ?? null, a.shiftId ?? null, a.eventId ?? null, a.amount ?? 0, (a.reason ?? "").trim(), a.detail === undefined ? "" : JSON.stringify(a.detail)]);
}
