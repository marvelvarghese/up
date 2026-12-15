import "./env";
import "../src/styles/globals.css";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { MobileApp } from "./app";

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <React.StrictMode>
    <MobileApp />
  </React.StrictMode>,
);
