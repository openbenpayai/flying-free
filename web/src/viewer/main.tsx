import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/tokens.css";
import "./viewer.css";
import { ViewerApp } from "./ViewerApp.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");

createRoot(root).render(
  <StrictMode>
    <ViewerApp />
  </StrictMode>,
);
