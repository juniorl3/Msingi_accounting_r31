// Shows the current language on every screen without changing the screens' code: text and a few attributes are swapped for their Kiswahili wording and put back
// when the language is switched back. React keeps writing English; whatever it writes is translated again. Browser only.
import { getLang, subscribeLang, translateText } from "./i18n.ts";

const ATTRS = ["placeholder", "title", "aria-label", "alt"];
const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"]); // PRE holds receipts, which are written in the right language when they are made
type Rec = { en: string; out: string };
const texts = new WeakMap<Node, Rec>();
const attrs = new WeakMap<Element, Map<string, Rec>>();

function skipped(n: Node): boolean {
  for (let p: Element | null = n.nodeType === 1 ? (n as Element) : n.parentElement; p; p = p.parentElement) {
    if (SKIP.has(p.tagName)) return true;
    if (p.hasAttribute && p.hasAttribute("data-no-i18n")) return true;
  }
  return false;
}
function doText(n: Node) {
  if (n.nodeType !== 3 || skipped(n)) return;
  const cur = n.nodeValue ?? "", rec = texts.get(n), en = rec && cur === rec.out ? rec.en : cur; // anything else is new English written by the app
  const out = getLang() === "en" ? en : translateText(en);
  if (out !== cur) n.nodeValue = out;
  if (out !== en) texts.set(n, { en, out }); else texts.delete(n);
}
function doAttr(el: Element, name: string) {
  const cur = el.getAttribute(name); if (cur === null || skipped(el)) return;
  let m = attrs.get(el); const rec = m?.get(name), en = rec && cur === rec.out ? rec.en : cur;
  const out = getLang() === "en" ? en : translateText(en);
  if (out !== cur) el.setAttribute(name, out);
  if (out !== en) { if (!m) attrs.set(el, m = new Map()); m.set(name, { en, out }); } else m?.delete(name);
}
function walk(root: Node) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  if (root.nodeType === 1) { const el = root as Element; if (SKIP.has(el.tagName)) return; for (const a of ATTRS) doAttr(el, a); }
  for (let c = root.firstChild; c; c = c.nextSibling) walk(c);
}
let observer: MutationObserver | null = null, pending = false;
/** Starts translating `root` (the whole page by default) and keeps doing so as the screens change. Call once. */
export function startDomTranslation(root: Node = document.body) {
  if (observer) return;
  observer = new MutationObserver(list => {
    if (getLang() === "en" && !pending) return;
    for (const m of list) {
      if (m.type === "characterData") doText(m.target);
      else if (m.type === "attributes") { if (m.target.nodeType === 1) doAttr(m.target as Element, m.attributeName ?? ""); }
      else m.addedNodes.forEach(walk);
    }
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  const all = () => { pending = true; walk(root); try { document.title = getLang() === "en" ? titleEn : translateText(titleEn); } catch { /* no title */ } pending = false; };
  const titleEn = (() => { try { return document.title; } catch { return ""; } })();
  subscribeLang(all);
  all();
}
