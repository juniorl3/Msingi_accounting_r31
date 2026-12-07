import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "./styles.css";
import { initLang } from "./i18n";
import { startDomTranslation } from "./domTranslate";
initLang();
const root = ReactDOM.createRoot(document.getElementById("root")!);
root.render(<React.StrictMode><ErrorBoundary><App /></ErrorBoundary></React.StrictMode>);
startDomTranslation(); // after the first render: the screens are translated as they appear
