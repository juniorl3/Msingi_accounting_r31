// Stock-taking rules. PURE: no database. Quantities are in milli-units (1000 = 1 unit) like the rest of Msingi; values are whole TZS.
export type CountLine = { lineId: number; itemId: number; name: string; category: string; unit: string; systemMilli: number; countedMilli: number | null; unitCost: number; adjustedEventId: number | null };

/** Counted minus what the books say right now. Null until the item has been counted: an uncounted item is NOT assumed to be zero. */
export const varianceMilli = (l: Pick<CountLine, "systemMilli" | "countedMilli">): number | null => (l.countedMilli === null ? null : l.countedMilli - l.systemMilli);
/** Estimated value of the difference at the average cost (the posted value is worked out by the stock ledger itself). */
export const varianceValue = (l: Pick<CountLine, "systemMilli" | "countedMilli" | "unitCost">): number | null => { const v = varianceMilli(l); return v === null ? null : Math.round(v / 1000 * l.unitCost); };

export type CountSummary = { items: number; counted: number; uncounted: number; matched: number; over: number; short: number; gainValue: number; lossValue: number; netValue: number; accuracyPct: number | null };
export function summarise(lines: CountLine[]): CountSummary {
  let matched = 0, over = 0, short = 0, gain = 0, loss = 0, counted = 0;
  for (const l of lines) { const v = varianceMilli(l); if (v === null) continue; counted++; const val = varianceValue(l) ?? 0; if (v === 0) matched++; else if (v > 0) { over++; gain += val; } else { short++; loss += -val; } }
  return { items: lines.length, counted, uncounted: lines.length - counted, matched, over, short, gainValue: gain, lossValue: loss, netValue: gain - loss, accuracyPct: counted ? Math.round(matched / counted * 1000) / 10 : null };
}

export type PlanItem = { line: CountLine; qtyMilli: number; skipReason?: string };
/** What finishing the count would post: one adjustment per counted item that differs and has not been posted yet. */
export function adjustmentPlan(lines: CountLine[]): { post: PlanItem[]; skipped: PlanItem[] } {
  const post: PlanItem[] = [], skipped: PlanItem[] = [];
  for (const l of lines) {
    const v = varianceMilli(l); if (v === null || v === 0 || l.adjustedEventId !== null) continue;
    if (v > 0 && l.systemMilli <= 0 && l.unitCost <= 0) skipped.push({ line: l, qtyMilli: v, skipReason: "Stock was found but no cost is known. Receive it through Receive stock with its cost instead." });
    else post.push({ line: l, qtyMilli: v });
  }
  return { post, skipped };
}
/** A typed count: blank means "not counted yet", otherwise a number of 0 or more with up to 3 decimals. */
export function parseCounted(text: string): number | null | "bad" {
  const t = text.trim().replace(/,/g, ""); if (t === "") return null;
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return "bad";
  const n = Math.round(Number(t) * 1000); return Number.isSafeInteger(n) ? n : "bad";
}
/** How far to trust a count before finishing: warns about big differences that are more likely typing mistakes. */
export function suspicious(l: CountLine, ratio = 0.5, minValue = 100_000): boolean {
  const v = varianceMilli(l), val = varianceValue(l); if (v === null || val === null || v === 0) return false;
  return Math.abs(val) >= minValue && (l.systemMilli === 0 || Math.abs(v) / l.systemMilli >= ratio);
}
