/**
 * 兼容旧导入路径：命令执行逻辑已迁入共享核心 `src/core/commands.ts`、`src/core/static.ts`，
 * CLI 与 MCP 都只做各自的协议适配。
 */
export * from "../core/commands.ts";
export * from "../core/static.ts";
