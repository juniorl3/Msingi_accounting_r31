import assert from "node:assert/strict";
const SRC = new URL("../../src/", import.meta.url).pathname;
const imp = (f: string) => import(SRC + f);
const D = await imp("db.ts"), L = await imp("ledger.ts"), P = await imp("parties.ts"), V = await imp("vatReport.ts"), B = await imp("business.ts"), I = await imp("itemsDb.ts"), Pos = await imp("posLog.ts"), U = await imp("usersDb.ts"), Perm = await imp("permissions.ts");
await D.initialise(); await L.initialiseLedger(); await P.initialiseParties(); await V.initialiseVat(); await B.initialiseBusiness(); await I.initialiseItems(); await I.initialiseReturns();
const d = await D.db(); const sel = (sql: string, p: unknown[] = []) => d.select(sql, p) as Promise<any[]>;
// people who exist BEFORE roles are first set up: an exact manager, a customised manager, a cashier and an accountant
await d.execute("INSERT INTO settings(key,value) VALUES('perm_cashsend_granted','1') ON CONFLICT(key) DO NOTHING");
await Pos.initialisePos();
const ownerId = await U.createUser({ name: "Owner", username: "owner", role: "owner", secret: "owner-pass" });
const exactMgr = await U.createUser({ name: "Exact Mgr", username: "exact", role: "manager", secret: "mgr-pass" }, ownerId);
const oddMgr = await U.createUser({ name: "Odd Mgr", username: "odd", role: "manager", secret: "mgr-pass", perms: ["sell", "stock"] }, ownerId);
const cashier = await U.createUser({ name: "Cash Ier", username: "cash", role: "cashier", secret: "cash-pass" }, ownerId);
const acct = await U.createUser({ name: "Old Acct", username: "oldacct", role: "accountant", secret: "acct-pass" }, ownerId);
await d.execute("DELETE FROM settings WHERE key='roles_seeded'"); await d.execute("DELETE FROM access_roles"); await Pos.initialisePos();
let roles = await U.listRoles(); const byName = (n: string) => roles.find((r: any) => r.name === n);
assert.ok(byName("Manager") && byName("Cashier") && byName("Accountant (read-only)") && byName("Stock viewer (read-only)") && byName("Storekeeper / Receiving Officer"), "ready-made roles exist, including the job roles");
assert.equal(byName("Accountant (read-only)").viewOnly, true); assert.equal(byName("Manager").viewOnly, false);
const users = async () => U.listUsers(); const u = async (id: number) => (await users()).find((x: any) => x.id === id);
assert.equal((await u(exactMgr)).roleName, "Manager", "a manager whose rights match exactly is linked to the role"); assert.equal((await u(oddMgr)).roleId, null, "a customised manager keeps their own rights");
assert.equal((await u(cashier)).roleName, "Cashier"); assert.equal((await u(acct)).roleName, "Accountant (read-only)"); assert.equal((await u(acct)).role, "accountant");
await Pos.initialisePos(); assert.equal(roles.length, (await U.listRoles()).length, "seeding runs once");

// owner defines a new role and assigns it
const sup = await U.saveRole(null, { name: "  Shop   Supervisor ", description: "Runs the floor", perms: ["sell", "discount", "refund", "stockview", "reports"], discountLimitPct: 10 }, ownerId);
const s1 = await U.createUser({ name: "Sam Super", username: "sam", role: "cashier", secret: "sam-pass", roleId: sup }, ownerId);
let sam = await u(s1); assert.equal(sam.roleName, "Shop Supervisor"); assert.deepEqual([...sam.perms].sort(), ["discount", "refund", "reports", "sell", "stockview"]); assert.equal(sam.discountLimitPct, 10); assert.equal(sam.role, "manager");
assert.equal(Perm.hasPerm(sam, "refund"), true); assert.equal(Perm.hasPerm(sam, "void"), false);
// changing the role updates everyone who holds it
await U.saveRole(sup, { name: "Shop Supervisor", perms: ["sell", "discount", "refund", "void", "stockview", "reports"], discountLimitPct: 15 }, ownerId);
sam = await u(s1); assert.ok(sam.perms.includes("void")); assert.equal(sam.discountLimitPct, 15);
const login = await U.login("sam", "sam-pass"); assert.equal(login.roleId, sup);
// read-only role: only view rights are ever kept, and the person is enforced as view-only
const aud = await U.saveRole(null, { name: "Auditor", perms: ["reports", "viewall", "sell", "stock", "accounting"], viewOnly: true }, ownerId);
const a1 = await U.createUser({ name: "Ali Auditor", username: "ali", role: "cashier", secret: "ali-pass", roleId: aud }, ownerId);
const ali = await u(a1); assert.equal(ali.role, "accountant"); assert.deepEqual([...ali.perms].sort(), ["reports", "viewall"], "write rights are stripped from a read-only role"); assert.equal(Perm.isViewOnly(ali), true);
assert.match((await sel("SELECT perms FROM users WHERE id=?", [a1]))[0].perms, /@accountant/, "stored with the marker the database layer enforces");
assert.equal((await U.listRoles()).find((r: any) => r.id === aud).perms.includes("sell"), false);
// turning a role read-only (and back) re-enforces everyone who holds it
await U.saveRole(sup, { name: "Shop Supervisor", perms: ["reports", "stockview", "sell"], viewOnly: true }, ownerId);
sam = await u(s1); assert.equal(sam.role, "accountant"); assert.deepEqual([...sam.perms].sort(), ["reports", "stockview"]); assert.equal(sam.discountLimitPct, 0);
await U.saveRole(sup, { name: "Shop Supervisor", perms: ["sell", "stockview"], discountLimitPct: 5 }, ownerId); sam = await u(s1); assert.equal(sam.role, "manager"); assert.equal(Perm.isViewOnly(sam), false);
// moving a person to another role / to their own rights
await U.updateUser(s1, { roleId: aud }, ownerId); assert.equal((await u(s1)).roleName, "Auditor"); assert.equal(Perm.isViewOnly(await u(s1)), true);
await U.updateUser(s1, { roleId: null, role: "cashier", perms: ["sell"], discountLimitPct: 0 }, ownerId); sam = await u(s1); assert.equal(sam.roleId, null); assert.deepEqual(sam.perms, ["sell"]); assert.equal(sam.role, "cashier");
// rules
await assert.rejects(U.saveRole(null, { name: "auditor", perms: ["reports"], viewOnly: true }, ownerId), /already a role/i, "names are unique, ignoring case");
await assert.rejects(U.saveRole(null, { name: "Empty RO", perms: ["sell"], viewOnly: true }, ownerId), /at least one view right/);
await assert.rejects(U.saveRole(null, { name: "X", perms: ["sell"] }, ownerId), /2 to 40/);
await assert.rejects(U.saveRole(null, { name: "Bad limit", perms: ["sell"], discountLimitPct: 150 }, ownerId), /0 to 100/);
await assert.rejects(U.saveRole(null, { name: "Hack", perms: ["sell"] }, exactMgr), /Only an owner/, "a manager cannot change roles");
await assert.rejects(U.deleteRole(aud, exactMgr), /Only an owner/);
await assert.rejects(U.deleteRole(aud, ownerId), /(has|have) this role/, "a role in use cannot be deleted");
assert.ok(!(await U.listRoles()).find((r: any) => r.name === "Hack"));
const owner = await u(ownerId); assert.equal(owner.role, "owner"); await U.updateUser(ownerId, { roleId: aud }, ownerId); assert.equal((await u(ownerId)).role, "owner", "the owner can never be given a lesser role");
await U.updateUser(a1, { roleId: null, role: "cashier", perms: ["sell"] }, ownerId); await U.deleteRole(aud, ownerId);
assert.ok(!(await U.listRoles()).find((r: any) => r.id === aud), "deleted"); await U.saveRole(null, { name: "Auditor", perms: ["reports"], viewOnly: true }, ownerId); // the name is free again
await assert.rejects(U.createUser({ name: "Zed", username: "zed", role: "cashier", secret: "zed-pass", roleId: aud }, ownerId), /no longer exists/);
// audit trail records role changes
assert.ok((await sel("SELECT COUNT(*) n FROM audit_log WHERE entity_type='role'"))[0].n >= 5);
console.log("roles e2e passed");
