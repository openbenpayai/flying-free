# flying-free

基于 [pi](https://github.com/earendil-works/pi) 的本地创作工作台：用自然语言描述想要的页面或视频，在浏览器里生成、预览、修改并导出。

## 两种产物

**互动 HTML** —— 一个能直接打开就看的网页作品：有排版、有交互、有动效。发给谁都能看，不用装软件、不用连服务器。适合讲解页、产品介绍、活动落地页这类「要能点、要能演」的内容，也是一个可以独立交付的成品——只想要网页，就不必出视频。

**视频成片** —— 同一份页面直接导出成 MP4，画面、动效和背景音乐都保留，音轨自动混好、音量对齐。拿来发视频号、做成宣传片，不用再碰剪辑软件。它是把页面这步再往前推一步，不重做内容。

## 工作流

1. **说清目标**：一句话说明要做什么、给谁看；有参考图就附上。
2. **选方向**：工作台先给 2–3 条真正不同的风格方向（版式、配色、动效各不相同），你挑一条，或者混搭。
3. **生成并预览**：成品在右侧实时预览，改一轮看一轮；做视频的话，页面满意了再出片。
4. **交付**：满意的结果可以直接发给别人、发到网上，或作为视频导出，不用再加工。

每个项目都是你用一句话新建出来的，配置、分镜、素材和成品都归在这个项目里，互不干扰。右侧文件栏能预览、下载成品，也可以直接查看页面源码，方便二次修改。

## 功能

- **Flying Free 创作台**：用一句话生成网页或视频，可附参考图、选定模型；最近做过的项目都在列表里，一眼分清哪些是网页、哪些是视频。
- **持续修改**：改一轮看一轮，对哪一步不满意就回退重来，也能从某一步另起一个版本对比着看，不丢之前的思路。
- **作品管理**：做过的每个作品都留在项目里，可以随时回来接着改、改名或删除，也能看到每次大概花了多少、运行到哪一步。
- **文件随手看**：成品和素材在右侧栏就能预览、下载，图片、音频、PDF、Word 文档和网页都支持，改完自动刷新。
- **浏览器里完成一切设置**：登录模型服务、填写密钥、选用哪些模型，都不用到命令行，在设置页点几下就好。
- **简体中文 / 繁体中文 / 英文界面**：首次打开跟随浏览器语言，随时在「设置 → 常规 → 语言」切换。

## 快速开始

### 直接下载桌面版

不想装 Node.js，可以直接下载安装包（macOS，Apple 芯片 / arm64）：

**[下载最新版](https://github.com/openbenpayai/flying-free/releases/latest)**

下载后打开 `.dmg`，把 flying-free 拖进「应用程序」。

安装包暂未做 Apple 公证，**首次运行前必须先执行一次下面的命令**解除隔离，否则系统会拦截（提示「无法验证开发者」或「Apple 无法检查是否包含恶意软件」，且可能没有「打开」按钮）：

```bash
xattr -dr com.apple.quarantine /Applications/flying-free.app
```

然后就能正常双击启动。执行一次即可——应用启动后会自动清除自身的隔离标记，之后（包括移动、更新后）一般不必再手动处理。

> 不方便用终端时，也可以：双击被拦后去「系统设置 → 隐私与安全性」，拉到最底部点「仍要打开」；或在「应用程序」里右键 flying-free →「打开」再点「打开」。但这两种方式在部分 macOS 版本上对未公证应用不一定给入口，命令行是最稳的。

Intel（x64）机型可通过 Rosetta 运行，但不再单独提供安装包。

### 从源码运行

需要 Node.js 22.19.0 或更高版本：

```bash
git clone https://github.com/openbenpayai/flying-free.git
cd flying-free
npm install
npm run dev
```

打开 [http://127.0.0.1:30141](http://127.0.0.1:30141) 就能开始，创作台在 [http://127.0.0.1:30141/studio](http://127.0.0.1:30141/studio)。

首次使用先登录一个模型服务（或填入它的 API 密钥），之后就能直接生成。设置都在浏览器里，不用改配置文件。

**想做视频**：本机还需要装好 Chrome 和 `ffmpeg`（用来把页面录成视频）。只做网页则不需要。

## 配置

**平时可以跳过这一节**——直接用默认设置就能创作。下面是给需要改端口、放到局域网、或自建部署的人看的高级选项。

命令行参数优先于同名环境变量。变量名沿用上游的 `FLYING_FREE_*` 前缀，方便和部署脚本、文档对照。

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

模型相关的网络请求可走标准代理：`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`。

## 开发

想改代码时，常用命令：

```bash
npm run dev                      # 启动开发服务，端口 30141（Turbopack）
npm test                         # 跑单元测试（node --test，*.test.mjs）
node_modules/.bin/tsc --noEmit   # 类型检查
npm run lint                     # ESLint
```

改代码前的几点提醒：

- **不要**在开发期间执行 `npm run build` / `next build`：它会写 `.next/` 并干扰 dev server，构建只在正式部署时用。
- 页面偶尔报 `Module ... factory is not available`，先手动刷新一次；仍复现再按 [AGENTS.md](./AGENTS.md) 的流程重启服务，别改用 `next dev --webpack`。

代码分布（改哪里）：

- `app/studio`、`components/studio`、`lib/studio-*.ts` —— 创作台本体。
- `skills/html-mode`（出页引擎）、`skills/video-mode`（出片脚本）—— 生成流程。
- 其余目录是 flying-free 的基础能力（会话、模型、文件、MCP 等）。

架构说明、API 路由和主题笔记都在 [AGENTS.md](./AGENTS.md)。想把应用打包成可双击运行的桌面安装包（macOS / Windows），见 [桌面应用](./docs/desktop.md)。

## License

[MIT](./LICENSE)
