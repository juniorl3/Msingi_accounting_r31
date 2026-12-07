import { useSyncExternalStore } from "react";
import { getLang, subscribeLang } from "./i18n";
/** Makes a component draw again when the language changes (only needed where text is built in code, such as a receipt preview). */
export const useLang = () => useSyncExternalStore(subscribeLang, getLang, getLang);
