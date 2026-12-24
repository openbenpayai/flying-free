# 开发说明

这篇文档面向修改 flying-free 源码的贡献者，覆盖本地开发、测试、构建、发布与渲染性能基准。使用方式见 [README](../README.md)，命令与接口见 [CLI 与 MCP 参考](reference.md)。

## 本地开发

```bash
npm ci
npm run typecheck
npm test                          # Node 测试 + Viewer 前端测试（jsdom）
npm run build                     # 构建 Viewer 到 web/dist/
npm run build:server              # 编译 CLI 和 MCP 服务端到 dist/
node bin/flying-free.mjs --help
npm pack --dry-run                # 检查 npm 发布内容
```

`bin/flying-free.mjs` 优先运行 `dist/` 中的编译产物，缺失时才回退到 TypeScript 源码。开发时可用 `node --experimental-strip-types src/cli/index.ts doctor --json` 或 `npm run mcp` 直接运行源码。Viewer 依赖 `web/dist/`，修改前端后需重新执行 `npm run build`。`prepack` 会依次构建前端和服务端，`skills/` 随 npm 包发布。

全量 `npm test` 会启动 Chrome 运行渲染集成测试，耗时较长；只跑单元与前端测试可先执行 `FF_SKIP_RENDER_INTEGRATION=1 npm test`，再单独运行渲染集成用例。修改 `src/cli` 或 MCP 提示词后，先 `npm run build:server` 再实测 `dist/` 产物。

## 渲染性能基准与调试开关

渲染默认复用同进程内的 Chrome 进程（每次任务仍是独立 BrowserContext）；长视频导出在满足条件时自动双页面并行、按帧号有序写入单个 FFmpeg，画面一致性抽检不通过会自动回退串行重渲染一次。成片仍保持原分辨率和帧率、JPEG 质量 95、`libx264 medium / CRF 18` 与音频混合参数，不引入低画质预览档。

```bash
npm run bench:render                        # 连续自检 + 六个固定离线导出场景
npm run bench:render -- --suite inspect     # 仅连续自检 standard × 5
npm run bench:render -- --suite export      # 仅导出场景
npm run bench:render -- --compare .ff-bench/reports/baseline.json
```

基准产物只写入被忽略的 `.ff-bench/`（固定测试作品、JSON 报告），不会修改用户作品。每组记录冷启动、预热一次、测量三次的中位数，并附带 Node / Chrome 资源消耗与分阶段诊断（`timings.diagnostics`，可选字段，旧消费者不受影响）。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `FF_RENDER_WORKERS` | `auto` | `auto` / `1` / `2`，控制导出并行页面数；强制双页仍执行一致性校验与回退保护 |
| `FF_BROWSER_REUSE` | `1` | 设为 `0` 退回一次性 Chrome 实例，用于对照或排障 |
| `FF_BROWSER_IDLE_MS` | `60000` | 最后一个页面释放后回收 Chrome 的空闲等待毫秒数 |
| `FF_CHROME_GPU` | `auto` | `auto` / `0` / `1`，用于 GPU 加速 A/B 对照 |
| `FF_SHOT_OPTIMIZE` | 关 | 设为 `1` 启用截图编码 `optimizeForSpeed`（实验开关，默认不开） |
| `FF_SHOT_TIMEOUT_MS` | `3000` | 单帧截图等待合成器的超时毫秒数 |

MCP / CLI / Viewer 退出时会关闭复用的 Chrome 子进程与临时配置目录；MCP 输入结束会等待在途请求完成后再清理。

## 构建与发布

- **产物结构**：npm 包包含 `bin/`、`dist/`、`skills/`、`web/dist/`（见 `package.json` 的 `files`）。发布前务必运行 `npm run build`、`npm run build:server` 与 `npm pack --dry-run`，确认 CLI、MCP 服务端、Viewer 前端和 Skill 文档都在包内。`prepack` 会自动执行前端与服务端构建。
- **版本号**：遵循语义化版本修改 `package.json` 的 `version`，同步检查 `web/package.json`（如有）与变更日志。
- **发布**：在仓库根目录执行 `npm publish`（需要已登录 npm 账号并启用双因素认证；交互式发布若返回 403 缺少 OTP，可加 `--otp <code>` 重试）。
- **验证发布包**：发布后可用 `npx -y flying-free doctor --json` 与 `npx -y flying-free mcp` 冒烟验证新版本。

## 改动边界

- 不修改公开的产品 API、页面协议和 Viewer 行为，除非任务明确要求并同步更新 [使用指南](guide.md)、[CLI 与 MCP 参考](reference.md) 与 Skill 文档。
- 修改创作流程或提示词时，同步更新 `skills/flying-free/` 与 `skills/flying-free/references/`，保持单一事实来源。
- 渲染优化与实验开关改动应附带基准对比结果，默认行为保持成片质量不变。
