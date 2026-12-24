#!/usr/bin/env node
// Agent 友好子命令的入口（由 bin/flying-free.mjs 分发到本文件）：
// 发布包里跑 dist/cli/index.js，源码仓库里用 Node 类型剥离直接跑 src/cli/index.ts。
import { runCli } from "./main.ts";
import { closeAllBrowsers } from "../render/chrome.ts";

const code = await runCli(process.argv.slice(2));
// 退出前关掉复用中的 Chrome（子进程与临时 profile 一起清掉），不留残留进程
await closeAllBrowsers().catch(() => undefined);
// 显式退出：渲染 / 浏览器驱动可能留下已关闭但尚未回收到事件循环的句柄，别让命令挂着不返回。
process.exit(code);
