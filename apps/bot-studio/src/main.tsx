import * as React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { setPageLanguage } from "./i18n";
import "./styles.css";

setPageLanguage();
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
