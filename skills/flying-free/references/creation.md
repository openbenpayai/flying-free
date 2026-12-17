# 创作流程

宿主 Agent 负责需求、内容与页面代码；flying-free CLI 提供模板规范、项目脚手架、自检截图与视频导出。全程不需要调用模型或密钥。

## 流程总览

```text
理解需求 → 选模板 / 读规范 → init 建项目 → 写 page.html
        → inspect 截图拼图 → 看图修正（循环）→ render 导出 → 交付
```

模板正文是按 flying-free 内置工具写的，读到时按下面的对照换成你的能力：

| 模板正文里的写法 | 外部 Agent 怎么做 |
| --- | --- |
| `read_skill("<id>")` | 运行 `npx -y flying-free template <id>` |
| `preview_sheet`（含 `frames`） | 运行 `npx -y flying-free inspect <目录> --frames N --json`，再查看输出的拼图图片 |
| `render_video` | 运行 `npx -y flying-free render <目录> --json` |
| `write_file` / `edit_file` | 用宿主自己的文件读写 / 编辑工具 |
| `ask_choice` | 在回复里直接向用户提问，给出 2–3 个选项，等用户回答；不要替用户做决定 |
| `web_search` / `web_fetch` | 用宿主自己的联网工具；没有联网能力时基于用户提供的资料，并说明局限 |
| `synth_voice` | CLI 不生成配音；需要声音时由你准备音频文件放进项目 `assets/`，否则不要声明音频 |

## 1. 理解需求

先判断已有信息够不够开工，只问真正影响成品的缺口（一次 1–2 个问题，能自己合理决定的不问）：

- **主题与结论**：讲什么、给谁看、看完要记住哪一句话。
- **形式**：可交互页面（拖动 / 答题 / 小工具）还是按时间演示的成片页。
- **画幅与时长**：横屏 16:9、竖屏 9:16、方形 1:1、4:5；是否需要导出 MP4、时长上限（成片最长 120 秒）。
- **资料**：数据、论文、图片、品牌信息是否已提供；涉及事实、数字、文献时只能用给定或核实过的来源，缺了就标注「待核对」，不要编造。
- 用户已明确说「按模板 / 按某个参考做」或描述足够清楚时直接推进，不强迫选择模板或画幅。

## 2. 选模板、读规范

```bash
npx -y flying-free templates --json
npx -y flying-free template <id>
```

- 从 12 个入口模板里按「是否交互 / 画幅 / 题材」选最接近的（见 `references/templates.md`），读它的完整规范：版式、必备模块、分幕时间表、常见坑、页面契约。
- 题材是教学 / 科研 / 商业时再读领域规范：`template education` / `template research` / `template business`。模板负责版式与契约，领域规范负责内容准确性与结构，两者叠加使用。
- 没有匹配模板时：读最接近的一个借用结构，或跳过模板，直接按 `references/html-protocol.md` 和 `references/animation.md` 创作。

## 3. 初始化项目

```bash
npx -y flying-free init <项目目录> --template <id> --canvas <16:9|9:16|1:1|4:5> --title "<标题>" --json
```

- 项目目录名即工作台项目 id：以字母或数字开头，只含字母、数字、`.`、`_`、`-`，最长 64 字符（如 `pythagorean`、`q3-report`）。不要用中文 / 空格目录名。
- `--template` 写入 `.project.json`；`--canvas` 省略时用模板默认画幅，否则 `16:9`。
- 项目已存在（有 `.project.json`）时 `init` 只更新传入字段，不覆盖已有页面；续改已有项目可以跳过这一步。
- 目录里已有用户自己的页面资产也没关系：`init` 只补 `.project.json`，不会删除任何文件。

## 4. 规划内容与时间线

- 动笔前先用几行列出结构：**幕 / 状态 → 时刻 → 内容 → 画面**。长视频没有时间表几乎一定会出现「某章一闪而过」或「总时长对不上」。
- 每屏只讲一个结论 / 一个数字 / 一个关系；标题写结论，不写「数据概览」这类空标签。
- 文字量遵循模板约束（如要点 ≤ 24 字、一屏 ≤ 3 个要点）；放不下就拆幕，不要缩小字号硬塞。
- 可交互页面也要规划「导出时没人操作」的时间线：在 `data-duration-ms` 内用时间驱动自动演示（拖动参数、逐题作答），停在一个能看清结论的最终状态。

## 5. 写 `page.html`

- 单文件、自包含：CSS / JS / SVG 内联，图片放 `assets/` 用相对路径引用（参考 `references/html-protocol.md`）。
- 固定画幅、不滚动、尺寸用 `vw` / `vh`；在 `window.__ff.meta` 写宽高，在 `<html data-duration-ms>` 或 `meta.durationMs` 写时长。
- 动画与交互状态都是时间的纯函数或数据状态的纯函数（参考 `references/animation.md`）：不依赖随机数、真实时钟或点击才出画面。
- 有交互的页面：实时操作要真的可用（原生 `<input type="range">` / `<button>` 等），同时提供 `window.__ff.seek(t)` 或由时间表驱动的自动演示。
- 用宿主写文件工具整页写入；改稿时先读现有 `page.html`，只改受影响的片段，保留用户在自己项目里做的改动。

## 6. 自检与修正循环（必做）

```bash
npx -y flying-free inspect <项目目录> --frames 6 --json
```

1. 解析 JSON：`outputPath` 是拼图文件路径，`durationMs` / `durationSource` / `timesMs` / `pageErrors` / `blockedRequests` / `warnings` 都要看。
2. **实际打开并查看这张拼图**（用你的图片 / 视觉能力读取 `outputPath`）。没看过图不算自检。
3. 按 `references/quality-check.md` 逐项检查：画幅溢出、首帧、每一幕 / 状态、文字截断、时长、报错、外网请求。
4. 有问题就改 `page.html`，再跑 `inspect` 复看受影响的画面；通常 1–3 轮收敛。同一问题两轮没改好就换做法，不要无限微调。
5. 帧数选择：短视频（≤ 10 秒）默认 6 帧足够；长视频 30–90 秒用 9–12 帧，确保每一幕至少被采样到一次。

## 7. 导出与交付

用户要成片（说「导出视频 / 要 MP4 / 一分钟视频」等）时：

```bash
npx -y flying-free render <项目目录> --output <名字>.mp4 --json
```

- 先通过 `inspect` 再 `render`；导出通常耗时几十秒到几分钟，如实告知进度。
- 成功后读 JSON 的实测规格：`width × height`、`fps`、`durationMs`、`bytes`、`outputPath`、`warnings`，按这些值向用户汇报，不要凭猜测写规格。
- `warnings` 里有外网拦截或默认时长提示时，优先修复页面并重新导出。
- 导出失败（`success:false`）时把 `error` 和 `hint` 转告用户；`missing_deps` 表示本机缺 Chrome / ffmpeg / ffprobe，按 `hint` 安装即可，不要伪造成功结果。
- 交付物：项目目录（`page.html` + `assets/` + `preview.jpg`）+ 成片（如有）。告诉用户项目可继续编辑，以及如何再次导出。

## 8. 在浏览器 / 工作台里打开

- 让用户亲手操作交互页面：`npx -y flying-free preview <项目目录>`（默认 `http://127.0.0.1:4173/`，`--port` 换端口，`--no-open` 不开浏览器）。这是前台常驻命令，放到后台终端或让用户自己执行。
- 在 flying-free 工作台里继续改或导出：`npx -y flying-free studio <项目目录>`（会把工作目录 / 当前项目切到这个项目并打开浏览器）。已有 `page.html` 的项目会直接进入「修改」阶段，不会重新走需求确认。

## 9. 端到端示例

```bash
npx -y flying-free doctor --json
npx -y flying-free templates --json
npx -y flying-free template math-dynamic-demo
npx -y flying-free init pythagorean --template math-dynamic-demo --canvas 16:9 --json
# 用宿主写文件工具写 pythagorean/page.html
npx -y flying-free inspect ./pythagorean --frames 9 --json
# 打开 pythagorean/preview.jpg 检查并修正
npx -y flying-free render ./pythagorean --output result.mp4 --json
```
