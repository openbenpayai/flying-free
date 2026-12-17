# flying-free

**用自然语言，把知识、数据和想法变成可交互、可演示、可传播的可视化作品——需要时再导出成视频，全程在本地完成。**

你描述需求，Agent 查资料、给方向、出页面；你在工作台里比方向、预览成片、提修改意见，最后一键导出。模型完全由你自己配（支持 OpenAI Chat Completions / Responses 与 Anthropic Messages 协议），密钥只存在你的机器上。

![创作台主界面](docs/screenshots/01-studio.jpg)

> 截图为 README 准备的演示项目（虚构的「周末市集」落地页）。

## 60 秒介绍视频

https://github.com/user-attachments/assets/3260e520-5cf2-4cfd-b726-3382b2cb3d78

从首次配置模型、新建项目，到需求 → 选稿 → 生成 → 预览修改 → 导出成片的完整流程（GitHub 上可直接播放）。

## 快速开始

需要 **Node.js ≥ 22.19**。一条命令启动（从 npm 下载，启动本机服务并自动打开浏览器）：

```bash
npx flying-free
```

或者安装成全局命令：

```bash
npm i -g flying-free
flying-free
```

常用选项（`flying-free --help` 查看全部）：

| 选项 | 作用 |
| --- | --- |
| `--port 30141` | 换端口（默认 30140） |
| `--no-open` | 只起服务，不自动打开浏览器 |
| `--project-dir ~/projects` | 预设默认工作目录 |

### 桌面版（macOS，Apple Silicon）

从 [GitHub Releases](https://github.com/openbenpayai/flying-free/releases) 下载 `.dmg`，拖进「应用程序」。首次运行前清一次隔离标记（未公证）：

```bash
xattr -dr com.apple.quarantine /Applications/flying-free.app
```

之后正常双击启动。桌面版自带 Node 运行时，与 npm 版共用设置和密钥（`~/.flying-free/`）。

### 第一次使用

1. **设置 › 模型 → 添加端点**：选协议（OpenAI Chat Completions / Responses 或 Anthropic Messages）、填接口地址和密钥，点「探测模型」勾选要用的模型——一个端点可以挂多个模型；探测不到时也能手动填模型 id。不预置厂商。
2. **右上角「工作目录」**：选一个文件夹，项目产物都会生成在它下面。
3. **新建项目**：在输入台描述你想要的页面（例如「做一页咖啡新品上市落地页，首屏要有价格和预约按钮」），或直接点首屏的模板卡。

输入台左下角「附件」可带素材（单个 ≤ 20 MB，一次最多 10 个）；图片按图片读取，文本按 UTF-8 读取。

导出成片需要本机装有 `ffmpeg`（含 `ffprobe`）和 Chrome / Chromium / Edge 之一：

```bash
brew install ffmpeg
```

也可用环境变量指定路径：`FF_FFMPEG_PATH`、`FF_FFPROBE_PATH`、`FF_CHROME_PATH`。

## 它是怎么工作的

一个项目走完五个阶段，阶段条实时显示进度：

| 阶段 | 做什么 | 产出 |
| --- | --- | --- |
| 1 需求 `brief` | 问清需求缺口，联网查资料 | `research.json` |
| 2 选稿 `directions` | 给 2–3 个方向草稿，你选一个（或再来一批） | `drafts.json` + `drafts/*.html` |
| 3 生成 `generate` | 把选中的方向做成第一版页面 | `page.html` |
| 4 预览 `revise` | 按你的反馈逐轮修改 | `page.html` |
| 5 导出 `deliver` | 导出成片（16:9 / 9:16 / 1:1 / 4:5） | 按需求提炼命名的 mp4 |

阶段由确定性的状态机推进：工具真的跑完、你选了方向、导出成功才前进；当前阶段用不上的工具会被拦下。随时可以停、可以回头改。

## 模板

首屏内置 12 个场景模板（教学 / 科研 / 数据 / 商业 / 营销 / 创意 / 生活）：点一张卡即填入示例需求并绑定版式与画幅，项目建好后不能更换。

模板就是技能，在 `src/agent/skills/<id>/SKILL.md`；加一个模板只需新增一个目录，在 frontmatter 写 `template: true`、`title`、`summary`、`category`、`canvas` 等字段，正文写清版式与页面要求。

## 在外部 Agent 中使用（Claude / Codex / Cursor 等）

flying-free 可以作为 Skill、MCP Server 或两者一起交给外部 Agent 使用：由宿主模型负责理解需求与编写页面，flying-free 提供模板规范、项目脚手架、多帧截图自检和 MP4 导出——**不需要给 flying-free 再配一次模型或密钥**。

### 方式一：安装 Skill（+ CLI）

```bash
npx skills add openbenpayai/flying-free --skill flying-free
# 指定全局安装到 Codex
npx skills add openbenpayai/flying-free --skill flying-free -a codex -g
```

对外 Skill 位于 [`skills/flying-free/`](skills/flying-free/SKILL.md)，会根据当前环境自适应：有 flying-free MCP 工具时优先用 MCP，没有 MCP 但宿主有终端能力时用 CLI；同一操作不会重复调用两边。

### 方式二：配置 MCP Server（推荐配合 Skill）

`npx -y flying-free mcp` 以 stdio 方式启动 MCP Server（MCP 客户端配置）：

```json
{
  "mcpServers": {
    "flying-free": {
      "command": "npx",
      "args": ["-y", "flying-free", "mcp"]
    }
  }
}
```

MCP 采用**原子工具型**设计：不内嵌模型，由宿主 Agent 思考、设计、写页面、看图修正。协议能力如下：

| 类型 | 内容 |
| --- | --- |
| Tools | `list_templates`、`check_environment`、`read_skill`、`create_project`、`read_page`、`write_page`、`edit_page`、`preview_sheet`、`render_video`；`preview_sheet` 直接在结果里返回拼图图片 |
| Resources | `flying-free://skills/<id>`（内置模板与领域规范）、`flying-free://guides/<name>`（overview / creation / templates / html-protocol / animation / quality-check） |
| Prompts | `create-teaching-animation`、`create-product-launch-film`、`create-data-story`、`create-interactive-quiz` |

Resources 直接读取仓库里的 Markdown（模板仍是 `src/agent/skills/` 那一套），新增模板自动对所有入口生效；不支持 Resources / Prompts 的客户端也能通过 `list_templates` + `read_skill` 获取同样内容。创作知识只维护一份、渲染能力只实现一份，内置 Agent / 对外 Skill / MCP 共用同一套核心能力。

安装 Skill 后直接向 Agent 提需求，例如 `$flying-free 帮我制作一个讲解勾股定理的交互式动画，支持拖动三角形顶点，并导出成一分钟的视频`。

### CLI 子命令（无 MCP 时由 Skill 调用，也可直接使用）

CLI 子命令都支持 `--json`，失败时输出 `{ "success": false, "error": "..." }` 并以非 0 退出：

| 命令 | 作用 |
| --- | --- |
| `npx flying-free doctor --json` | 检查 Node / Chrome / ffmpeg 等依赖 |
| `npx flying-free templates --json` | 列出可用模板与领域规范 |
| `npx flying-free template math-dynamic-demo` | 输出模板完整创作规范 |
| `npx flying-free init pythagorean --template math-dynamic-demo --canvas 16:9 --json` | 初始化项目（写入 `.project.json`） |
| `npx flying-free inspect ./pythagorean --frames 9 --json` | 多帧截图拼图 + 页面报错 / 外网请求检查 |
| `npx flying-free render ./pythagorean --output result.mp4 --json` | 导出 MP4 |
| `npx flying-free preview ./pythagorean` | 启动本地交互预览（静态服务） |
| `npx flying-free studio ./pythagorean` | 在 flying-free 工作台打开项目（已生成的页面直接进入修改阶段） |
| `npx flying-free mcp` | 以 MCP Server（stdio）方式运行，供外部 Agent 调用 |

## 截图

| 资料 | 选稿 |
| --- | --- |
| ![资料面板](docs/screenshots/02-research.jpg) | ![选稿面板](docs/screenshots/03-drafts.jpg) |

| 设置 › 模型 | 深色主题 |
| --- | --- |
| ![设置 · 模型](docs/screenshots/07-settings-model.jpg) | ![深色主题](docs/screenshots/08-dark.jpg) |

## 配置与数据

全部保存在本机：

- `~/.flying-free/settings.json`：全局设置（工作目录、默认模型、端点、工具开关、最大回合数等）
- `~/.flying-free/keys.json`：LLM 密钥（0600，按端点存一份）；`app-keys.json`：TTS / 联网搜索
- `~/.flying-free/projects/<projectId>/sessions/`：会话记录
- `<工作目录>/<projectId>/`：项目产物（`page.html`、`assets/`、`drafts/`、`research.json` 等）

单次运行最大回合数默认 60（1–500），在「设置 › 常规 › 运行」里调整。

## 开发

```bash
npm install
npm run build && npm run server   # 单端口 http://127.0.0.1:30140，打开终端打印的 ?token= 地址
npm run dev:server                # 另开 npm run dev:web 使用 Vite 热更新（127.0.0.1:5173）
npm run typecheck
npm test                          # 服务端 + 前端测试，均不联网
npm run cli -- --faux             # 端到端冒烟（本地假模型）
npm run dist:mac                  # 打 macOS arm64 dmg
```

服务端直接以 TypeScript 源码运行（Node 类型剥离）；`npm publish` 前 `prepack` 会构建前端并把服务端编译到 `dist/`（Node 不允许剥离 `node_modules` 里的 `.ts`）。

架构与设计文档：[Agent 内核](docs/agent-design.md) · [创作台前端](docs/front-design.md) · [阶段状态机](docs/workflow-design.md) · [HTTP 接口](docs/http-api.md)。

## 现状与限制

- 导出成片依赖本机 `ffmpeg` 与 Chrome / Chromium / Edge。
- `synth_voice` 目前只适配了 MiniMax；配乐未做；暂无登录与多语言。
- 前端只有 jsdom 行为测试，暂无视觉回归测试。
