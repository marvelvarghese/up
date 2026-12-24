import "./env";
import "../src/styles/globals.css";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { applyLanguage } from "../src/lib/i18n";
import { MobileApp } from "./app";

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
// No server drew this page first: it can be in the right language from its first frame (up-reach RC-2).
applyLanguage();
createRoot(root).render(
  <React.StrictMode>
    <MobileApp />
  </React.StrictMode>,
);
