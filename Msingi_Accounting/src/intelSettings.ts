// Msingi Intelligence settings: the reorder assumptions only. This is configuration, not accounting: nothing here touches the ledger or stock.
import { db } from "./db.ts";
import { getActiveBusiness } from "./business.ts";
import { checkReplenishSettings, DEFAULT_REPLENISH } from "./intelligence.ts";
import type { ReplenishSettings } from "./intelligence.ts";

const KEYS: Record<keyof ReplenishSettings, string> = { leadDays: "intel_lead_days", safetyDays: "intel_safety_days", coverDays: "intel_cover_days", windowDays: "intel_window_days" };
export async function getReplenishSettings(): Promise<ReplenishSettings> {
  const biz = await getActiveBusiness(), rows = await (await db()).select<Array<{ key: string; value: string }>>("SELECT key,value FROM business_settings WHERE business_id=? AND key LIKE 'intel_%'", [biz.id]);
  const out = { ...DEFAULT_REPLENISH }; for (const [k, key] of Object.entries(KEYS)) { const r = rows.find(x => x.key === key); if (r && Number.isInteger(Number(r.value))) (out as any)[k] = Number(r.value); }
  return checkReplenishSettings(out).length ? { ...DEFAULT_REPLENISH } : out; // a damaged value never breaks the page
}
export async function saveReplenishSettings(s: ReplenishSettings): Promise<void> {
  const bad = checkReplenishSettings(s); if (bad.length) throw new Error(bad.join(" "));
  const biz = await getActiveBusiness(), d = await db();
  for (const [k, key] of Object.entries(KEYS)) await d.execute("INSERT INTO business_settings(business_id,key,value) VALUES(?,?,?) ON CONFLICT(business_id,key) DO UPDATE SET value=excluded.value", [biz.id, key, String((s as any)[k])]);
}
