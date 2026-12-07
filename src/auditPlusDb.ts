// Advanced audit reports: SELECT only. Reads till actions and accounting events for a date range into one feed.
import { db } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { eventRef } from "./itemsDb.ts";
import { areaOf, byOf, describeDetails } from "./auditPlus.ts";
import type { AuditEvent } from "./auditPlus.ts";

const day = (s: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Enter valid dates."); return s; };
export async function loadAuditEvents(from: string, to: string, limit = 5000): Promise<{ events: AuditEvent[]; users: Array<{ id: number; name: string }>; truncated: boolean }> {
  day(from); day(to); if (from > to) throw new Error("The start date is after the end date.");
  const d = await db(), biz = await getActiveBusiness();
  const users = (await d.select<Array<{ id: number; name: string }>>("SELECT id,name FROM users ORDER BY name COLLATE NOCASE")).map(u => ({ id: Number(u.id), name: u.name }));
  const nameOf = (id: number | null) => (id === null ? "" : users.find(u => u.id === id)?.name ?? `User ${id}`);
  const till = await d.select<Array<{ id: number; at: string; kind: string; user_id: number | null; approver_id: number | null; event_id: number | null; shift_id: number | null; amount_tzs: number; reason: string; detail: string }>>(
    "SELECT id,at,kind,user_id,approver_id,event_id,shift_id,amount_tzs,reason,detail FROM pos_actions WHERE (business_id=? OR business_id IS NULL) AND day BETWEEN ? AND ? AND kind NOT IN ('login','sale') ORDER BY id DESC LIMIT ?", [biz.id, from, to, limit]);
  const sys = await d.select<Array<{ id: number; at: string; event_type: string; entity_type: string; entity_id: string; details: string }>>(
    "SELECT id,datetime(created_at,'localtime') at,event_type,entity_type,entity_id,details FROM audit_log WHERE date(created_at,'localtime') BETWEEN ? AND ? ORDER BY id DESC LIMIT ?", [from, to, limit]);
  const ev: AuditEvent[] = [
    ...till.map(r => ({ key: `t${r.id}`, source: "till" as const, at: r.at, kind: r.kind, area: areaOf(r.kind), userId: r.user_id === null ? null : Number(r.user_id), user: nameOf(r.user_id === null ? null : Number(r.user_id)), approverId: r.approver_id === null ? null : Number(r.approver_id), approver: nameOf(r.approver_id === null ? null : Number(r.approver_id)),
      ref: r.event_id ? eventRef(Number(r.event_id)) : r.shift_id ? `Shift ${r.shift_id}` : "", amount: Number(r.amount_tzs), text: r.reason })),
    ...sys.map(r => { const by = byOf(r.details); return { key: `s${r.id}`, source: "system" as const, at: r.at, kind: r.event_type, area: areaOf(r.event_type), userId: by, user: nameOf(by), approverId: null, approver: "", ref: `${r.entity_type} #${r.entity_id}`, amount: 0, text: describeDetails(r.entity_type, r.entity_id, r.details) }; })];
  ev.sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
  return { events: ev, users, truncated: till.length >= limit || sys.length >= limit };
}
