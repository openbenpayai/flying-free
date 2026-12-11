import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/studio.css";
import "./styles/panels.css";
import { App } from "./app/App.tsx";
import { rememberTokenFromUrl } from "./store/token.ts";

// 渲染前先处理地址栏里的 ?token=（服务端启动时打印的地址）：记住并从地址栏抹掉
rememberTokenFromUrl();

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
