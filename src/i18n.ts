// Language support. English is the source text of the app; Kiswahili is looked up by that exact English text (see sw.ts). Text with no entry stays English.
import { SW, SW_RECEIPT } from "./sw.ts";

export type Lang = "en" | "sw";
export const LANGS: Array<{ code: Lang; label: string }> = [{ code: "en", label: "English" }, { code: "sw", label: "Kiswahili" }];
export const isLang = (x: unknown): x is Lang => x === "en" || x === "sw";
const KEY = "msingi.lang";

let current: Lang = "en";
const listeners = new Set<() => void>();
export const getLang = (): Lang => current;
export const subscribeLang = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** Changes the language for the whole app and remembers it on this computer. */
export function setLang(l: Lang, remember = true) {
  if (!isLang(l) || l === current) return;
  current = l;
  if (remember) { try { localStorage.setItem(KEY, l); } catch { /* storage can be blocked */ } }
  try { document.documentElement.lang = l; } catch { /* no document in tests */ }
  listeners.forEach(f => f());
}
/** Reads the remembered language at start-up. */
export function initLang() { try { const v = localStorage.getItem(KEY); if (isLang(v)) setLang(v, false); } catch { /* none */ } }

const squash = (s: string) => s.replace(/\s+/g, " ");
const UPPER = new Map<string, string>();       // "SAVE" -> "Save": ALL-CAPS labels find their entry and stay in capitals
for (const k of Object.keys(SW)) UPPER.set(k.toUpperCase(), k);
type Pattern = { re: RegExp; sw: string };
const PATTERNS: Pattern[] = Object.keys(SW).filter(k => /\{\d\}/.test(k)).map(k => ({ re: new RegExp("^" + k.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "(.+?)") + "$"), sw: SW[k] }));
const fill = (s: string, args: ReadonlyArray<string | number>) => s.replace(/\{(\d)\}/g, (m, i) => (args[Number(i)] === undefined ? m : String(args[Number(i)])));

function lookup(core: string, receipt: boolean): string | undefined {
  if (receipt && SW_RECEIPT[core] !== undefined) return SW_RECEIPT[core];
  if (SW[core] !== undefined) return SW[core];
  if (core === core.toUpperCase() && /[A-Z]/.test(core)) {
    if (receipt && SW_RECEIPT[core] !== undefined) return SW_RECEIPT[core];
    const k = UPPER.get(core); if (k !== undefined) return SW[k].toUpperCase();
  }
  for (const p of PATTERNS) { const m = core.match(p.re); if (m) return fill(p.sw, m.slice(1)); }
  return undefined;
}
/** The text in the given language (default: the current one). Surrounding spaces are kept; unknown text is returned unchanged. */
export function translateText(s: string, lang: Lang = current, receipt = false): string {
  if (lang === "en" || !s) return s;
  const core = squash(s.trim()); if (!core) return s;
  const hit = lookup(core, receipt);
  return hit === undefined ? s : s.slice(0, s.length - s.trimStart().length) + hit + s.slice(s.trimEnd().length);
}
/** For text built in code (notices, receipts): `t("Cash received is {0} short of the total.", amount)`. */
export function t(s: string, ...args: Array<string | number>): string { return fill(translateText(s), args); }
/** Receipt wording: same as t, but words such as Change mean what a receipt means. Pass the language explicitly for a given receipt, or leave it for the current one. */
export const tReceipt = (lang: Lang = current) => (s: string) => translateText(s, lang, true);
