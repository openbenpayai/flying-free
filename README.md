<p align="center"><img src="docs/assets/logo.png" width="84" alt="flying-free"></p>

# flying-free

**用一句话，把想法变成可以交互的网页，也可以导出视频。**  
在 Agent 对话里创作和修改，在本地作品页里预览和交付。

[![Node.js ≥ 22.19.0](https://img.shields.io/badge/Node.js-%E2%89%A522.19.0-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![npm](https://img.shields.io/npm/v/flying-free?logo=npm&label=npm)](https://www.npmjs.com/package/flying-free)

宿主 Agent（Codex、Claude Code、Cursor 等）负责理解需求、设计分镜、编写页面和看图验收；flying-free 负责项目管理、多场景组装、旁白与字幕、截图自检、MP4 导出和本地作品页。**flying-free 不运行另一个大模型，无需额外配置大模型密钥。** 项目文件与渲染都在本地完成，只有使用云端旁白时，文案会发送给所选语音服务。

## 35 秒看懂 flying-free

![《从一句话到交互课件》封面：拖动勾股定理顶点，三个正方形面积实时变化](docs/assets/video-cover.jpg)

https://github.com/user-attachments/assets/607ae092-d13c-4f95-93b0-245c8e8b88fa

35 秒静音说明视频《从一句话到交互课件》：拖动顶点看面积变化 → 说出需求 → 在 Viewer 里亲手操作 → 直接说怎么改 → 自由交互与自动演示 → 下载 HTML 或导出 1080P MP4。不想等视频，先打开[可交互的勾股定理课件](examples/pythagorean-theorem/page.html)试一试。

## 亲自体验

下载 [`examples/pythagorean-theorem/page.html`](examples/pythagorean-theorem/page.html)（[原始文件](https://raw.githubusercontent.com/openbenpayai/flying-free/main/examples/pythagorean-theorem/page.html)），用浏览器直接打开即可离线使用，不依赖外网资源。

- 拖动顶点 A 或 B，三个正方形面积与 `a² + b² = c²` 实时变化，直角始终在 C 点。
- 点击「自动演示」看 10 秒自动演示；拖动顶点或点击「重置」随时接管，回到 3-4-5。
- 页面用同一套状态逻辑实现 `window.__ff.seek(ms)`，所以交互课件也能原样导出成视频。

## 可以做什么

| 类型 | 适合什么 | 试试这样对他说 |
| --- | --- | --- |
| 交互课件 | 可拖动、可操作的学科演示 | 做一个能拖动顶点验证勾股定理的交互课件。 |
| 科普动画 | 把一个概念讲清楚的短动画，可导出 MP4 | 做一支 45 秒的科普动画，讲清楚闰年是怎么来的。 |
| 数据故事 | 用图表与叙事讲清一组数据 | 把这份季度销售数据做成可滚动的数据故事，突出复购率变化。 |
| 演示汇报 | 可翻页的交互式演示，适合分享 | 做一份 8 页的产品发布会演示，支持键盘翻页。 |

同一份作品既是可交互的 HTML 页面，也是可导出 MP4 的源文件；支持 `16:9`、`9:16`、`1:1`、`4:5` 画幅与 `720P–4K` 分辨率，一次创作、多规格交付。

## 快速开始

需要 **Node.js ≥ 22.19.0**。推荐给 Agent 配置 MCP 并安装 Skill；只配置 MCP 也能创作，纯终端用法见 [CLI 示例](docs/reference.md#cli-示例)。

**1. 检查本机环境**

```bash
npx -y flying-free doctor --json
```

按结果中的 `inspect`、`render`、`voice`、`viewer` 查看可用能力。导出 MP4 需要 Chrome / Chromium / Edge 之一，以及 `ffmpeg` 和 `ffprobe`。

**2. 接入 MCP Server**（支持 `mcpServers` 的客户端；其他客户端选择 stdio，命令填 `npx`，参数依次为 `-y`、`flying-free`、`mcp`）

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

**3. 安装 Skill**

```bash
npx skills add openbenpayai/flying-free --skill flying-free
# 或安装到 Codex 全局
npx skills add openbenpayai/flying-free --skill flying-free -a codex -g
```

**4. 第一次创作**

安装后直接对 Agent 说：

> 给初中生做一个勾股定理交互课件。拖动直角三角形的顶点时，让三个正方形的面积跟着变化。

拿到预览后继续：

> 把面积标注放大，再加一段自动演示。

## 工作方式

**提出需求 → 对话改稿 → 本地预览 → HTML / MP4 交付**

- **提出需求**：宿主 Agent 负责理解需求、确认方案、编写页面与验收；flying-free 负责组装、自检、导出，不调用额外大模型，无需大模型密钥。
- **对话改稿**：不满意直接说怎么改，例如「把面积标注放大，再加一段自动演示。」Agent 只改受影响的部分并复检。
- **本地预览**：在本地作品页（Viewer）里亲手操作、切换画幅和分辨率，自助下载 HTML 或导出 MP4。项目与渲染都在本机。
- **交付**：离线可用的单文件 HTML，或通过技术检查的 MP4 成片。

## 更多文档

| 文档 | 内容 |
| --- | --- |
| [使用指南](docs/guide.md) | 创作流程、工程方式、素材、字幕、自检、交付与恢复 |
| [CLI 与 MCP 参考](docs/reference.md) | CLI 命令、MCP 工具接口、配置、目录与旁白引擎 |
| [开发说明](docs/development.md) | 本地开发、测试、构建、发布与渲染基准 |
| [创作交互理念](docs/interaction-design.md) | 需求确认、质量闭环与架构分工 |
| [flying-free Skill](skills/flying-free/SKILL.md) | Agent 创作方法，以及页面协议、运动设计、交互、质量检查等专项参考 |
