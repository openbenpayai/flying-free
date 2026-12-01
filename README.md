# flying-free

基于 [pi](https://github.com/earendil-works/pi) 的本地创作工作台：用自然语言描述想要的页面或视频，在浏览器里生成、预览、修改并导出。生成走的是真实的 pi 智能体会话，因此会话、文件、模型和扩展能力都沿用 pi，而不是另起一套。

根路径是 pi 的会话工作区，[`/studio`](http://127.0.0.1:30141/studio) 是 **Flying Free** 创作台。

## 两种产物

**互动 HTML** —— 单文件、自包含的 `index.html`，可以直接用浏览器打开，样式和脚本内联、尽量不依赖外网 CDN。画幅固定（默认 1920×1080），靠等比缩放适配窗口而不是重排；需要竖屏时按 1080×1920 生成。页面默认由 `config.json` 驱动引擎生成，只有确实需要自由版式时才手写整页。

**视频成片** —— 先按 HTML 模式把页面做出来，再由随附脚本逐帧定格截图、交给 ffmpeg 编码，产物是 `index.mp4`，与 `index.html` 同目录。页面里声明的背景音乐会自动混入音轨并做响度归一，不需要自己写 ffmpeg 合成命令。

## 工作流

1. **说清目标**：一句话说明要做什么、给谁看；有参考图就附上。
2. **选方向**：工作台先给 2–3 条真正不同的风格方向（版式、配色、动效各不相同），你挑一条，或者混搭。
3. **生成并预览**：页面在右侧实时预览，改一轮看一轮；视频模式在页面定稿后再出片。
4. **交付**：项目目录里就是 `index.html`（视频项目还有 `index.mp4`），可直接部署或转发。

每个项目是一个普通文件夹，新建时在用户主目录下生成 `~/<时间戳>-<随机数>`，不污染仓库；配置、分镜、素材和产物都留在里面。右侧文件栏可以预览、下载，也可以直接读源码。

## 功能

- **Flying Free 创作台**：HTML / 视频两种输出，最近项目（标注 HTML / VIDEO）、参考图附件、模型选择。
- **会话工作区**：按项目浏览、继续、重命名、导出和删除对话，查看运行状态、上下文占用、花费与压缩信息。
- **两种分支方式**：**新会话**从较早的消息复制出独立会话；**从此处编辑**在当前会话里开分支。
- **项目文件工具**：浏览和上传文件、查看 Git diff，预览源码、Markdown、图片、音频、PDF 和 DOCX，文件变化自动刷新。
- **Git worktree**：从侧边栏切换 checkout，同一仓库的会话仍然归在一起。
- **网页配置**：Provider 登录和 API Key、模型与模型测试、插件包、技能、MCP，都在浏览器里完成。
- **简体中文 / 繁体中文 / 英文界面**：首次打开跟随浏览器语言，可在「设置 → 常规 → 语言」切换。

## 快速开始

需要 Node.js 22.19.0 或更高版本：

```bash
git clone <YOUR_REPO_URL>
cd flying-free
npm install
npm run dev
```

打开 [http://127.0.0.1:30141](http://127.0.0.1:30141)，创作台在 [http://127.0.0.1:30141/studio](http://127.0.0.1:30141/studio)。服务默认只监听 `127.0.0.1`。

首次使用先在 **Models** 面板登录 Provider 或填入 API Key；模型和凭据与 pi 共用同一份存储。

**视频成片的额外依赖**：本机需要 Chrome 和 `ffmpeg`（`ffprobe` 用于核对成片时长与规格）。缺少时不影响 HTML 模式。

## 配置

命令行参数优先于同名环境变量。变量名沿用上游的 `FLYING_FREE_*` 前缀，方便和 flying-free 的部署脚本、文档对照。

| 参数或环境变量 | 作用 | 默认 |
| --- | --- | --- |
| `--port <port>` / `PORT` | 监听端口 | `30141` |
| `--hostname <host>` / `FLYING_FREE_HOSTNAME` | 监听地址 | `127.0.0.1` |
| `--no-open` / `FLYING_FREE_NO_OPEN=1` | 启动后不自动打开浏览器 | 自动打开 |
| `FLYING_FREE_PASSWORD` | 开启浏览器密码登录；未设置则不校验 | 关闭 |
| `FLYING_FREE_ALLOWED_HOSTS` | 额外允许的代理或自定义域名，逗号分隔 | 未设置 |
| `FLYING_FREE_APP_NAME` | PWA 名称 | `flying-free` |
| `FLYING_FREE_IDLE_TIMEOUT_MS` | 会话空闲回收时间（毫秒，`0` 关闭） | `600000`（10 分钟） |
| `PI_CODING_AGENT_DIR` | 使用另一份 pi agent 数据目录 | `~/.pi/agent` |
| `PI_CODEMODE_MAX_WORKERS` | 同时运行的 codemode 脚本上限 | `8`（pi 自身默认 2） |

模型与 Provider 请求遵循标准 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`。

### 内网访问

```bash
FLYING_FREE_PASSWORD='<足够长的随机密码>' npm run dev:lan
```

绑定非回环地址等于把一个能执行命令的智能体暴露到网络上，务必设置长随机密码，并且不要让它以明文 HTTP 暴露在公网。需要外部访问时走 HTTPS 反向代理或 VPN，并把代理域名加进 `FLYING_FREE_ALLOWED_HOSTS`。密码校验本身不加密连接。

## 开发

```bash
npm run dev                      # 30141，Turbopack
npm test                         # node --test，*.test.mjs
node_modules/.bin/tsc --noEmit   # 类型检查
npm run lint                     # ESLint
```

- 开发期间**不要**执行 `npm run build` / `next build`：它会写入 `.next/` 并干扰 dev server。构建只用于发布。
- 浏览器侧出现 `Module ... factory is not available` 时先显式刷新页面；仍复现再按 [AGENTS.md](./AGENTS.md) 的流程重启 server，不要改为 `next dev --webpack`。
- 代码分布：`app/studio`、`components/studio`、`lib/studio-*.ts` 是创作台，`skills/html-mode`（出页引擎）与 `skills/video-mode`（出片脚本）是生成流程；其余是 flying-free 的基础能力。架构说明、API 路由和主题笔记见 [AGENTS.md](./AGENTS.md)。

## 与上游的关系

本项目 fork 自 [agegr/flying-free](https://github.com/agegr/flying-free)（MIT），在其上增加了创作台：`app/studio`、`components/studio`、`lib/studio-*.ts`、`skills/*-mode`，以及配套的文件预览、音频与预览沙箱改动。会话、模型、MCP、文件访问等基础能力与上游保持一致；上游的其余文档保留在 `docs/` 下，涉及未改动部分时仍然适用。

同步上游时优先保住上述目录里的本地改动，其余部分尽量跟随上游。

## License

[MIT](./LICENSE)
