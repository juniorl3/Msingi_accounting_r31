import { useEffect, useState } from "react";
import { createUser, deleteRole, listRoles, listUsers, resetSecret, saveRole, updateUser } from "./usersDb";
import { PERMS, PERM_LABEL, ROLES, ROLE_LABEL, ROLE_DEFAULT, ROLE_DISCOUNT_LIMIT, JOB_ROLES, VIEW_PERMS, checkRole } from "./permissions";
import type { AppUser, Perm, Role, RoleDef } from "./permissions";
import { SecretSetter } from "./Auth";
import { USERNAME_RULE, suggestUsername, validUsername } from "./pinLogic";
import { Modal, msg } from "./ui";
import { AUTO_LOCK_CHOICES } from "./healthLogic";

export default function Users({ me, onNotice, onMeChanged, autoLock, onAutoLock }: { me: AppUser; onNotice: (m: string) => void; onMeChanged: () => void; autoLock: number; onAutoLock: (minutes: number) => void }) {
  const [users, setUsers] = useState<AppUser[]>([]), [roles, setRoles] = useState<RoleDef[]>([]), [edit, setEdit] = useState<AppUser | "new" | null>(null), [tab, setTab] = useState<"people" | "roles">("people"), [roleEdit, setRoleEdit] = useState<RoleDef | "new" | null>(null), [askDelete, setAskDelete] = useState<number | null>(null);
  const load = () => Promise.all([listUsers().then(setUsers), listRoles().then(setRoles)]).catch(e => onNotice(msg(e)));
  useEffect(() => { void load(); }, []);
  const summary = (r: RoleDef) => r.perms.length ? r.perms.map(p => PERM_LABEL[p].split(" (")[0]).join(", ") : "Nothing";
  const del = async (r: RoleDef) => { try { await deleteRole(r.id, me.id); onNotice(`Role ${r.name} deleted.`); setAskDelete(null); await load(); } catch (e) { onNotice(msg(e)); setAskDelete(null); } };
  return <section className="panel">
    <div className="panel-head"><div><h3>Users and roles</h3><p>Everyone signs in with their own username and a password or PIN. Give each person a role that fits their job. You can create as many roles as you need, including read-only ones, and change them at any time.</p></div>{tab === "people" ? <button className="primary" onClick={() => setEdit("new")}>Add user</button> : <button className="primary" onClick={() => setRoleEdit("new")}>Add role</button>}</div>
    <div role="tablist" style={{ display: "flex", gap: 6, margin: "0 0 12px" }}>{(["people", "roles"] as const).map(t => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "primary" : "secondary"} onClick={() => setTab(t)}>{t === "people" ? `People (${users.length})` : `Roles (${roles.length})`}</button>)}</div>
    {tab === "roles" && <div className="table-wrap"><table><thead><tr><th>ROLE</th><th>TYPE</th><th className="right">PEOPLE</th><th>CAN DO</th><th></th></tr></thead><tbody>
      {roles.map(r => <tr key={r.id}><td className="description">{r.name}{r.description && <small style={{ display: "block", fontWeight: 400, color: "#7a8796", whiteSpace: "normal", maxWidth: 320 }}>{r.description}</small>}</td>
        <td>{r.viewOnly ? <b style={{ color: "#8a6d1f" }}>Read-only</b> : "Can make changes"}</td><td className="right">{r.users}</td>
        <td style={{ fontSize: 12, maxWidth: 360, whiteSpace: "normal", lineHeight: 1.45, overflowWrap: "anywhere" }}>{summary(r)}{!r.viewOnly && r.perms.includes("discount") ? ` · discount up to ${r.discountLimitPct}%` : ""}</td>
        <td style={{ whiteSpace: "nowrap" }}><button className="secondary" onClick={() => setRoleEdit(r)}>Edit</button>{askDelete === r.id ? <> <button className="secondary" onClick={() => del(r)}>Yes, delete</button> <button className="text-button" onClick={() => setAskDelete(null)}>No</button></> : <> <button className="text-button" onClick={() => setAskDelete(r.id)}>Delete</button></>}</td></tr>)}
      {!roles.length && <tr><td colSpan={5} className="muted">No roles yet. Add one.</td></tr>}</tbody></table></div>}
    {tab === "roles" && <p style={{ fontSize: 11, color: "#8995a3", margin: "10px 0 0" }}>Changing a role changes the rights of everyone who has it, straight away. A role that people still have cannot be deleted: give them another role first. A read-only role can only ever hold view rights, and the database refuses every change from those people.</p>}
    {tab === "people" && <>
    <div className="table-wrap"><table><thead><tr><th>NAME</th><th>USERNAME</th><th>ROLE</th><th>CAN DO</th><th className="right">DISCOUNT LIMIT</th><th>STATUS</th><th></th></tr></thead><tbody>
      {users.map(u => <tr key={u.id} style={{ opacity: u.active ? 1 : .55 }}><td className="description">{u.name}{u.id === me.id && <small style={{ display: "block", fontWeight: 400, color: "#9aa5b2" }}>you</small>}</td><td>{u.username}</td><td>{u.role === "owner" ? "Owner" : u.roleName ?? `Custom (${u.role === "accountant" ? "read-only" : u.role})`}{u.role === "accountant" && <small style={{ display: "block", color: "#8a6d1f" }}>read-only</small>}</td>
        <td style={{ fontSize: 12, maxWidth: 340, whiteSpace: "normal", lineHeight: 1.45, overflowWrap: "anywhere" }}>{u.role === "owner" ? "Everything" : u.perms.length ? u.perms.map(p => PERM_LABEL[p].split(" (")[0]).join(", ") : "Nothing"}</td>
        <td className="right">{u.perms.includes("discount") || u.role === "owner" ? `${u.discountLimitPct}%` : "—"}</td><td>{u.active ? "Active" : "Switched off"}</td><td><button className="secondary" onClick={() => setEdit(u)}>Edit</button></td></tr>)}
    </tbody></table></div>
    <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "12px 0 0", fontSize: 13, maxWidth: 420 }}>Lock the screen after
      <select value={autoLock} onChange={e => onAutoLock(Number(e.target.value))} style={{ width: "auto" }}>{AUTO_LOCK_CHOICES.map(m => <option key={m} value={m}>{m === 0 ? "never" : `${m} minute${m === 1 ? "" : "s"} idle`}</option>)}</select>
      <small style={{ color: "#8995a3" }}>This computer only</small></label>
    <p style={{ fontSize: 11, color: "#8995a3", margin: "10px 0 0" }}>PINs keep honest users apart and record who did what. They are not strong protection against someone who copies the database file, so keep the computer and backups safe.</p>
    </>}
    {roleEdit && <RoleForm role={roleEdit === "new" ? null : roleEdit} roles={roles} me={me} onClose={() => setRoleEdit(null)} onSaved={async () => { setRoleEdit(null); await load(); }} onNotice={onNotice} />}
    {edit && <UserForm user={edit === "new" ? null : edit} roles={roles} me={me} onClose={() => setEdit(null)} onSaved={async (changedMe) => { setEdit(null); await load(); if (changedMe) onMeChanged(); }} onNotice={onNotice} />}
  </section>;
}

function UserForm({ user, roles, me, onClose, onSaved, onNotice }: { user: AppUser | null; roles: RoleDef[]; me: AppUser; onClose: () => void; onSaved: (changedMe: boolean) => void; onNotice: (m: string) => void }) {
  const [sel, setSel] = useState<string>(!user ? "" : user.role === "owner" ? "owner" : user.roleId ? `r:${user.roleId}` : "custom"), [name, setName] = useState(user?.name ?? ""), [username, setUsername] = useState(user?.username ?? ""), [userTouched, setUserTouched] = useState(!!user), [role, setRole] = useState<Role>(user?.role ?? "cashier"), [perms, setPerms] = useState<Perm[]>(user?.perms ?? ROLE_DEFAULT.cashier);
  const [job, setJob] = useState(""), [limit, setLimit] = useState(String(user?.discountLimitPct ?? ROLE_DISCOUNT_LIMIT.cashier)), [active, setActive] = useState(user?.active ?? true), [secretFor, setSecretFor] = useState<"add" | "reset" | null>(null), [busy, setBusy] = useState(false);
  function pickJob(k: string) { setJob(k); const j = JOB_ROLES.find(x => x.key === k); if (j) { setRole(j.role); setPerms(j.perms); setLimit("0"); } }
  function pickRole(r: Role) { setJob(""); setRole(r); setPerms(ROLE_DEFAULT[r]); setLimit(String(ROLE_DISCOUNT_LIMIT[r])); }
  const toggle = (p: Perm) => setPerms(perms.includes(p) ? perms.filter(x => x !== p) : [...perms, p]);
  const chosen = sel.startsWith("r:") ? roles.find(r => r.id === Number(sel.slice(2))) : undefined, custom = sel === "custom";
  const lim = Number(limit), uname = userTouched ? username : suggestUsername(name), unameOk = validUsername(uname);
  async function save(newSecret?: string) {
    setBusy(true);
    try {
      if (!sel) throw new Error("Choose a role for this person.");
      if (custom && (!Number.isInteger(lim) || lim < 0 || lim > 100)) throw new Error("The discount limit is a whole percentage from 0 to 100.");
      const asRole: Role = sel === "owner" ? "owner" : custom ? role : "cashier", roleId = chosen ? chosen.id : null;
      if (!user) { await createUser({ name, username: uname, role: asRole, secret: newSecret!, perms, discountLimitPct: lim, roleId }, me.id); onNotice(`${name.trim()} added.`); onSaved(false); }
      else { await updateUser(user.id, { name, username: uname, role: user.role === "owner" ? undefined : custom ? role : undefined, perms: custom ? perms : undefined, discountLimitPct: custom ? lim : undefined, roleId: user.role === "owner" ? undefined : roleId, active }, me.id); onNotice(`${name.trim()} updated.`); onSaved(user.id === me.id); }
    } catch (e) { onNotice(msg(e)); }
    setBusy(false);
  }
  return <Modal eyebrow={user ? "EDIT USER" : "NEW USER"} title={user ? user.name : "Add a user"} onClose={onClose}>
    <label>Name<input value={name} onChange={e => setName(e.target.value)} autoFocus /></label>
    <label>Username (used to sign in)<input value={uname} onChange={e => { setUserTouched(true); setUsername(e.target.value); }} autoCapitalize="off" spellCheck={false} /></label>
    {uname && !unameOk && <p className="red-text" role="alert">{USERNAME_RULE}</p>}
    {user?.role === "owner" ? <p style={{ fontSize: 12, color: "#59697a" }}>Owners have every right and cannot be given a lesser role here. Add another owner first if you need to change this one.</p> : <>
      <label>Role<select value={sel} onChange={e => setSel(e.target.value)}>{!user && <option value="">Choose a role…</option>}
        {roles.map(r => <option key={r.id} value={`r:${r.id}`}>{r.name}{r.viewOnly ? " (read-only)" : ""}</option>)}<option value="custom">Custom: set this person's rights myself…</option></select></label>
      {chosen && <p style={{ fontSize: 12, color: "#59697a", margin: "4px 0 8px" }}>{chosen.description && <>{chosen.description} </>}{chosen.viewOnly ? <b>Read-only: can look, filter, print and export, and can never change anything. </b> : null}<b>Can do:</b> {chosen.perms.length ? chosen.perms.map(p => PERM_LABEL[p].split(" (")[0]).join(", ") : "nothing"}{!chosen.viewOnly && chosen.perms.includes("discount") ? `; discounts up to ${chosen.discountLimitPct}%` : ""}. <i>To change what this role can do, edit it on the Roles tab.</i></p>}
      {custom && <>
        <label>Base<select value={role === "owner" ? "cashier" : role} onChange={e => pickRole(e.target.value as Role)}>{ROLES.filter(r => r !== "owner").map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
        {role !== "accountant" && <label>Start from a job (optional)<select value={job} onChange={e => pickJob(e.target.value)}><option value="">Choose a job to fill in the permissions…</option>{JOB_ROLES.map(j => <option key={j.key} value={j.key}>{j.label}</option>)}</select></label>}
        {job && (() => { const j = JOB_ROLES.find(x => x.key === job)!; return <p style={{ fontSize: 12, color: "#59697a", margin: "4px 0 8px" }}><b>{j.label}:</b> {j.does} <i>Must not: {j.mustNot}</i></p>; })()}
        {role === "accountant" && <p style={{ fontSize: 12, color: "#59697a", margin: "8px 0" }}>Read-only: can open every report and filter, print and export them, but cannot sell, change or post anything, or open Settings, Users and TRA fiscalisation.</p>}
        {role !== "accountant" && <fieldset style={{ border: "1px solid #e3e8ee", borderRadius: 10, padding: "8px 12px", margin: "8px 0" }}><legend style={{ fontSize: 12, fontWeight: 700 }}>Permissions</legend>
          {PERMS.filter(p => p !== "users").map(p => <label key={p} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={perms.includes(p)} onChange={() => toggle(p)} /> {PERM_LABEL[p]}</label>)}
          <small style={{ color: "#8995a3" }}>Without a permission, the person can still ask a manager to approve a single action with the manager's PIN.</small></fieldset>}
        {role !== "accountant" && perms.includes("discount") && <label>Largest discount allowed (% of the sale)<input inputMode="numeric" value={limit} onChange={e => setLimit(e.target.value)} /></label>}
        <small style={{ color: "#8995a3" }}>For anything you will use again, make it a role on the Roles tab instead.</small></>}</>}
    {user && <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={active} onChange={e => setActive(e.target.checked)} disabled={user.id === me.id} /> Active (can sign in)</label>}
    <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
      {user ? <><button className="primary" disabled={busy || name.trim().length < 2 || !unameOk} onClick={() => save()}>{busy ? "Saving…" : "Save changes"}</button><button className="secondary" onClick={() => setSecretFor("reset")}>Reset password / PIN</button></>
        : <button className="primary" disabled={busy || name.trim().length < 2 || !unameOk} onClick={() => setSecretFor("add")}>Set password and add</button>}
      <button className="secondary" onClick={onClose}>Cancel</button></div>
    {secretFor && <SecretSetter title={user ? `New password or PIN for ${user.name}` : `Password or PIN for ${name.trim() || "the new user"}`} onCancel={() => setSecretFor(null)}
      onSet={async p => { setSecretFor(null); if (!user) await save(p); else { try { await resetSecret(user.id, p, me.id); onNotice(`Password changed for ${user.name}.`); } catch (e) { onNotice(msg(e)); } } }} />}
  </Modal>;
}

function RoleForm({ role, roles, me, onClose, onSaved, onNotice }: { role: RoleDef | null; roles: RoleDef[]; me: AppUser; onClose: () => void; onSaved: () => void; onNotice: (m: string) => void }) {
  const [name, setName] = useState(role?.name ?? ""), [desc, setDesc] = useState(role?.description ?? ""), [viewOnly, setViewOnly] = useState(role?.viewOnly ?? false), [perms, setPerms] = useState<Perm[]>(role?.perms ?? ["sell"]), [limit, setLimit] = useState(String(role?.discountLimitPct ?? 0)), [busy, setBusy] = useState(false);
  const toggle = (p: Perm) => setPerms(perms.includes(p) ? perms.filter(x => x !== p) : [...perms, p]);
  const shown = viewOnly ? VIEW_PERMS : PERMS.filter(p => p !== "users"), kept = perms.filter(p => shown.includes(p)), lim = Number(limit);
  const bad = checkRole({ name, perms: kept, discountLimitPct: viewOnly ? 0 : lim, viewOnly });
  function copyFrom(id: string) { const r = roles.find(x => x.id === Number(id)); if (!r) return; setViewOnly(r.viewOnly); setPerms(r.perms); setLimit(String(r.discountLimitPct)); if (!name.trim()) setName(`${r.name} copy`); }
  async function save() { setBusy(true); try { await saveRole(role?.id ?? null, { name, description: desc, perms: kept, discountLimitPct: viewOnly ? 0 : lim, viewOnly }, me.id); onNotice(role ? `Role ${name.trim()} updated${role.users ? `, and ${role.users} ${role.users === 1 ? "person" : "people"} now have the new rights` : ""}.` : `Role ${name.trim()} added.`); onSaved(); } catch (e) { onNotice(msg(e)); } setBusy(false); }
  return <Modal eyebrow={role ? "EDIT ROLE" : "NEW ROLE"} title={role ? role.name : "Add a role"} onClose={onClose}>
    <label>Role name<input value={name} onChange={e => setName(e.target.value)} autoFocus placeholder="e.g. Shop Supervisor, Auditor" /></label>
    <label>What is it for? (optional)<input value={desc} onChange={e => setDesc(e.target.value)} /></label>
    {!role && roles.length > 0 && <label>Start from an existing role (optional)<select defaultValue="" onChange={e => copyFrom(e.target.value)}><option value="">Copy the rights of…</option>{roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
    <label className="check-label"><input type="checkbox" checked={viewOnly} onChange={e => setViewOnly(e.target.checked)} /><span><b>Read-only</b> People with this role can look, filter, print and export, and can never change anything.</span></label>
    <fieldset style={{ border: "1px solid #e3e8ee", borderRadius: 10, padding: "8px 12px", margin: "8px 0" }}><legend style={{ fontSize: 12, fontWeight: 700 }}>{viewOnly ? "What they may look at" : "What they may do"}</legend>
      {shown.map(p => <label key={p} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}><input type="checkbox" style={{ width: "auto", minHeight: 0 }} checked={perms.includes(p)} onChange={() => toggle(p)} /> {PERM_LABEL[p]}</label>)}
      {!viewOnly && <small style={{ color: "#8995a3" }}>Without a right, the person can still ask a manager to approve a single action with the manager&rsquo;s PIN.</small>}</fieldset>
    {!viewOnly && kept.includes("discount") && <label>Largest discount allowed (% of the sale)<input inputMode="numeric" value={limit} onChange={e => setLimit(e.target.value)} /></label>}
    {role && role.users > 0 && <p style={{ fontSize: 12, color: "#59697a" }}>{role.users} {role.users === 1 ? "person has" : "people have"} this role. They get the new rights as soon as you save.</p>}
    {bad && name.trim() && <p className="red-text" role="alert">{bad}</p>}
    <div style={{ display: "flex", gap: 10, marginTop: 14 }}><button className="primary" disabled={busy || !!bad} onClick={save}>{busy ? "Saving…" : role ? "Save role" : "Add role"}</button><button className="secondary" onClick={onClose}>Cancel</button></div>
  </Modal>;
}
