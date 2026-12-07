// Pure rules for cash to bank.
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10)), b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000));
}
export const flagLate = (sent: string, today: string, days: number) => daysBetween(sent, today) > days;
/**
 * amount: the cash being taken out. book: what the books say the till holds. counted: what was actually counted (optional).
 * A count different from the books is a till shortage (negative) or surplus (positive), returned as overShort. The amount must not exceed what is really there.
 */
export function checkSend(i: { amount: number; book: number; counted?: number }): { overShort: number; available: number } {
  if (!Number.isSafeInteger(i.amount) || i.amount <= 0) throw new Error("Enter the amount in whole TZS.");
  if (i.counted !== undefined && (!Number.isSafeInteger(i.counted) || i.counted < 0)) throw new Error("Enter the counted cash in whole TZS.");
  const overShort = i.counted === undefined ? 0 : i.counted - i.book, available = i.counted === undefined ? i.book : i.counted;
  if (i.amount > available) throw new Error(`The till holds only TZS ${available.toLocaleString("en-US")}${i.counted === undefined ? " in the books" : " by your count"}. You cannot send TZS ${i.amount.toLocaleString("en-US")}.`);
  return { overShort, available };
}
