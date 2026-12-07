import { useSyncExternalStore } from "react";
import { LANGS, getLang, setLang, subscribeLang } from "./i18n";
import type { Lang } from "./i18n";

/** English / Kiswahili choice. Remembered on this computer; shown on the sign-in page and in the top bar. Its own labels are never translated. */
export default function LangSwitch({ compact }: { compact?: boolean }) {
  const lang = useSyncExternalStore(subscribeLang, getLang, getLang);
  return <span data-no-i18n style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
    <select aria-label="Language / Lugha" title="Language / Lugha" value={lang} onChange={e => setLang(e.target.value as Lang)} style={{ width: "auto", minHeight: 0, height: compact ? 30 : 36, padding: "0 8px", fontSize: 12, borderRadius: 8 }}>
      {LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}</select></span>;
}
