# CLI 与 MCP 参考

这篇文档列出 flying-free 的命令行工具、MCP 工具接口、项目目录与旁白配置。创作流程与交付方法见 [使用指南](guide.md)。

## CLI 示例

CLI 可以独立初始化项目、静态检查、查看时间轴、组装多场景工程、预览、合成旁白、截图检查和导出。方案、素材清单、字幕与版本管理仍优先由 MCP 管理（或直接编辑工程文件）；Viewer 交付由 MCP `open_viewer` 提供。**`lint` / `timeline` / `build --dry-run` 不启动 Chrome，也不写入工程数据；`inspect` / `render` 读取已有的 `page.html`，`build` 才会从 `composition.json` + `scenes/` 重新组装。**

**默认用 MCP，CLI 兜底**：有 MCP 时工程状态、正式记录与交付用 MCP；只有没有 MCP，或需要确定性、可脚本化的静态检查与诊断时才用 CLI；同一操作不重复调用两者。CLI 不写入 `.ff/quality.json`、视觉验收或导出记录。

### 从空目录到 MP4

```bash
npx -y flying-free init ./demo --canvas 16:9 --title "移动的圆" --json
```

`init` 只初始化项目并写入 `.project.json`。将下面的最小示例放到 `demo/page.html`：

```html
<!doctype html>
<html lang="zh-CN" data-duration-ms="3000">
  <meta charset="utf-8">
  <title>移动的圆</title>
  <style>
    body { margin: 0; background: #102238; }
    .dot {
      position: absolute; top: 45vh; left: 10vw;
      width: 10vmin; aspect-ratio: 1; border-radius: 50%;
      background: #ffcc66; animation: slide 3s ease-in-out both;
    }
    @keyframes slide { to { transform: translateX(70vw); } }
  </style>
  <div class="dot"></div>
</html>
```

```bash
# 静态检查（不启动 Chrome、不写工程）
npx -y flying-free lint ./demo --json

# 生成 demo/preview.jpg，查看拼图和 JSON 中的 quality、audit
npx -y flying-free inspect ./demo --frames 6 --json
# 精简摘要：状态、问题定位、覆盖情况与截图路径
npx -y flying-free inspect ./demo --frames 6 --detail summary --json
# 一次完成静态 + 浏览器运行时的综合检查（默认 standard）
npx -y flying-free check ./demo --json

# 导出 demo/result.mp4，检查 JSON 中的 technicalCheck
npx -y flying-free render ./demo --canvas 16:9 --resolution 1080p --fps 30 --output result.mp4 --json

# 可选：启动静态预览，默认 127.0.0.1:4173，按 Ctrl+C 停止
npx -y flying-free preview ./demo
```

导出优先使用 `window.__ff.meta.durationMs`，其次是 `data-duration-ms`，再尝试从有限动画推算；无法推算时默认 5 秒。短于 1 秒按 1 秒处理，超过 300 秒报错，不截断。指定 `--canvas` 或 `--resolution` 且省略 `--output` 时，默认文件名带规格后缀。

### 其他常用命令

| 命令 | 用途 |
| --- | --- |
| `npx -y flying-free skills --json` | 列出创作能力文档 |
| `npx -y flying-free skill html-protocol` | 阅读页面协议全文 |
| `npx -y flying-free lint ./demo --json` | 静态检查工程配置、场景源码、素材完整性、音频引用与时间轴冲突；不启动 Chrome |
| `npx -y flying-free timeline ./demo --json` | 只读输出多场景时长、起止、音轨、字幕与冲突 |
| `npx -y flying-free build ./demo --dry-run --json` | 校验多场景工程时间轴，不写入任何工程数据 |
| `npx -y flying-free build ./demo --json` | 组装 `page.html`；复用写入锁与版本保护，冲突时保留原页面 |
| `npx -y flying-free check ./demo --preset standard --json` | 一次完成静态 + 运行时综合检查，默认摘要，`--detail full` 展开 |
| `npx -y flying-free inspect ./demo --preset standard --json` | 一次检查整体、首尾与转场（推荐）；`quick` / `refine` 可换档；`--detail summary` 精简 |
| `npx -y flying-free inspect ./demo --entry drafts/A.html --json` | 检查已有草稿，不覆盖正式封面 |
| `npx -y flying-free inspect ./demo --times-ms 1400,1500,1600 --json` | 定点复看 1–24 个毫秒时刻，与 `--frames` 互斥 |
| `npx -y flying-free inspect ./demo --sampling scenes --json` | 每幕取代表画面；改成 `transitions` 取转场前后。两者都要求 `window.__ff.scenes`，不能与 `--frames` 或 `--times-ms` 混用。 |
| `npx -y flying-free voice ./demo --id intro --text "观察圆的位置变化。" --json` | 合成一句旁白，不会自动修改页面 |
| `npx -y flying-free viewer status --json` | 查看共享 Viewer 后台服务状态（PID / 端口 / 版本 / 项目数 / 导出数） |
| `npx -y flying-free viewer stop --json` | 停止共享 Viewer 后台服务；有导出进行中时拒绝，保留项目注册表、历史端口和访问 key |

用 `npx -y flying-free <子命令> --help` 查看参数。CLI 的 `inspect` 和 `render` 支持 `--json` 返回检查结果，但不会像 MCP 工具那样写入 `.ff/quality.json` 和 `.ff/export.json`。`mcp` 使用 stdio 传输 JSON-RPC 消息，不是普通的 `--json` 命令。新增的 `lint` / `timeline` / `build` / `check` 默认返回摘要（支持 `--detail summary|full`），有阻塞问题时退出码非零，普通警告不阻塞；`--json` 保证 stdout 只输出一份 JSON。

## MCP 接口速查

共 18 个工具：

| 用途 | 工具 |
| --- | --- |
| 环境与创作指南 | `check_environment`、`read_skill`（省略 `name` 列出全部） |
| 项目与方案 | `manage_project`（建项目 + 保存方案）、`get_project`（传 `project` 看状态，省略则列项目）、`save_drafts` |
| 页面与恢复 | `read_page`、`update_page`（`content` 整页写入 / `old_text`+`new_text` 精确替换）、`manage_versions`（含 `restore_page`） |
| 场景与素材 | `manage_scenes`、`manage_assets`、`synth_voice`、`synth_audio`、`manage_captions`、`build_composition`（默认组装并自检） |
| 检查与交付 | `preview_sheet`（默认 standard）、`confirm_visual_review`、`open_viewer`、`render_video` |

**默认路径**：工具默认 MCP，CLI 兜底；能力文档优先读已安装的 Skill 文件，未安装时用 `read_skill` / Resource；简单作品单页，分幕作品多场景；组装时默认自检；旁白默认同步生成字幕；自检默认 standard 档，修复后按需复检。

`preview_sheet` 默认返回 `summary`，其他工具默认返回精简结果，需要完整诊断或时间轴时传 `detail: "full"`；修改单个场景（`manage_scenes`）或单条字幕（`manage_captions`）可传 `detail: "summary"`，只返回变更摘要、总时长 / 数量与冲突。`read_skill` 默认返回摘要、关键点和 Resource URI；读取全文可传 `detail: "full"` 或访问 `flying-free://skills/<id>`。旧调用不传 `detail` 时保持原有默认返回契约。

- **Resources**：[入口指南](../skills/flying-free/SKILL.md) 对应 `overview`，[参考文档](../skills/flying-free/references/) 的文件名对应其余 ID：`creation`、`direction`、`visual-design`、`motion-design`、`html-protocol`、`animation`、`interaction`、`content-accuracy`、`quality-check`。
- **Prompts**：`create-teaching-animation`、`create-product-launch-film`、`create-data-story`、`create-interactive-quiz`。

## 配置与数据

### 项目目录

- **MCP**：`project` 可传绝对路径或相对作品根目录的项目名。根目录依次取 `FLYING_FREE_HOME`、`~/.flying-free/settings.json` 中的 `workCwd`、默认 `~/flying-free/`。旧配置里的 `workCwd` 若等于用户主目录，视为未设置。
- **CLI**：相对路径从终端当前目录解析，不跟随 `FLYING_FREE_HOME`。`init` 必须指定目录，`lint`、`timeline`、`build`、`check`、`inspect`、`render`、`voice`、`preview` 省略目录时使用当前目录。入口文件和输出文件使用项目内相对路径。
- **Viewer**：独立的本地共享后台服务（Viewer Daemon），默认优先监听 `127.0.0.1:31415`，被占用时自动回退到历史备用端口或系统分配端口。首次 `open_viewer` 按需启动，之后所有 Agent 进程与所有项目共用一个服务、一个作品库；关闭 Agent 后 Viewer 仍可访问。页面访问 key 与最近端口保存在 `~/.flying-free/viewer.json`；服务身份、PID、管理凭证、项目注册表与轮转日志保存在 `~/.flying-free/viewer-runtime/`（`runtime.json`、`runtime.lock`、`projects.json`、`viewer.log`，敏感文件权限 0600）。默认作品根目录下的项目自动发现；其他位置的项目仅在 `open_viewer` 后登记，保留原始位置不复制不迁移；同名项目用 `目录名-短路径摘要` 区分，侧栏仍显示真实标题并提示来源目录。用 `npx -y flying-free viewer status [--json]` 查看、`viewer stop [--json]` 停止（有 Viewer 导出进行中时拒绝）。作品链接用于本机预览，跨设备分享请下载交付文件。

项目目录名即项目 ID：以英文字母或数字开头，只含英文字母、数字、`.`、`_`、`-`，最长 64 个字符。标题可以用中文。若要在 CLI 中操作 MCP 默认目录下的作品，可运行 `npx -y flying-free inspect ~/flying-free/demo --json`。

### 旁白引擎

`voice` 和 `synth_voice` 默认使用 Edge TTS，音色 `zh-CN-YunxiNeural`，语速 `0.95`，句间停顿 `120ms`。需要切换服务时指定 `--engine` 或 MCP 的 `engine`；密钥只从运行进程的环境变量读取。

| 引擎 | 配置 |
| --- | --- |
| `edge` | 需要联网，无需 API 密钥 |
| `minimax` | `MINIMAX_API_KEY`；可选 `MINIMAX_GROUP_ID`、`MINIMAX_TTS_MODEL` |
| `doubao` | `DOUBAO_TTS_APP_ID`、`DOUBAO_TTS_ACCESS_TOKEN`，兼容 `VOLC_TTS_APP_ID`、`VOLC_TTS_ACCESS_TOKEN`；可选 `DOUBAO_TTS_CLUSTER` |
| `say` | macOS 本地语音。云端合成失败时默认尝试回退到 `say`，可用 `--no-fallback` 关闭。仅使用本地语音时直接指定 `--engine say`。 |

可通过 `FLYING_FREE_TTS_ENGINE`、`FLYING_FREE_TTS_VOICE`、`FLYING_FREE_TTS_RATE`、`FLYING_FREE_TTS_PITCH`、`FLYING_FREE_TTS_VOLUME`、`FLYING_FREE_TTS_EMOTION` 和 `FLYING_FREE_TTS_GAP_MS` 设置默认值。

音频默认写入 `assets/voice-<id>.mp3`，自动登记到素材清单。`assets/narration.json` 保存分句文案、实际使用的音色和参数、实测时长与起止时间，不含 API 密钥。改一句时复用同一 ID；文案和参数未变时可复用音频，`--force` 强制重做。

## 延伸阅读

- [使用指南](guide.md)：创作流程、工程方式、素材、字幕、自检、交付与恢复。
- [开发说明](development.md)：本地开发、测试、构建、发布与渲染基准。
- [flying-free Skill](../skills/flying-free/SKILL.md)：Agent 创作方法与专项参考文档。
