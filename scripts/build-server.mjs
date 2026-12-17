#!/usr/bin/env node
// 把服务端 TypeScript 编译成纯 JS（dist/），供 npm 包的 bin 运行。
//
// 为什么必须编译：Node 的类型剥离拒绝处理 node_modules 里的 .ts
// （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），而 npm 包安装后正好在
// node_modules 下。桌面版与本地开发把 src/ 放在包根目录、不在 node_modules 里，
// 所以仍可以直接跑 TS 源码，不依赖这份输出。
//
// 输出：
//   dist/server/**         tsc 编译结果（import 的 .ts 后缀经
//                          rewriteRelativeImportExtensions 改成 .js）
//   dist/agent/skills/**   技能 Markdown 原样复制（运行时按 ../agent/skills/ 读取）
//
// Usage: node scripts/build-server.mjs

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "dist");
const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

execFileSync(process.execPath, [tsc, "-p", join(repoRoot, "tsconfig.publish.json")], {
  cwd: repoRoot,
  stdio: "inherit",
});

cpSync(join(repoRoot, "src", "agent", "skills"), join(outDir, "agent", "skills"), { recursive: true });

console.log("[build-server] wrote", outDir);
