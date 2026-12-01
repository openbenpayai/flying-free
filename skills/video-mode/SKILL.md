---
name: frame-studio-video
description: Flying Free 的视频成片任务：先按 html-mode 技能把页面做出来，再用本技能把 index.html 导出成 MP4。
---

# Flying Free · 视频成片模式

产物是一条视频。页面部分**不在本技能里重做**：先按 html-mode 技能把页面做出来，再回到本技能出片。

## 步骤
1. **先执行 html-mode 技能**（<本技能目录>/../html-mode/SKILL.md）：需求简报、广度选型、规格、生成 index.html、验收，全部按它来。做完这一步，当前目录应有可播放的 index.html。
2. 出片：node <本技能目录>/html-to-mp4/render.mjs index.html
   （需 Chrome + ffmpeg；逐帧定格截图再编码。成品与 index.html 同目录，即 index.mp4；中间帧走临时目录。）
   - **背景音乐会由 render.mjs 自动混入**（读取页面里的 AUDIO.music 并做响度归一），不要自己手写 ffmpeg 合成音轨。
3. 核对成片：ffprobe 看时长 / 分辨率 / 帧率是否符合预期；必要时抽 1-2 帧看画面。
4. 交付：index.html + index.mp4；一句话说明时长与规格。

## 前提检查
- 当前目录**已有** index.html → 跳过第 1 步，直接出片。
- 当前目录**没有** index.html → 先走 html-mode 技能把页面做出来。
- 画面要改 → 按 html-mode 的流程改 config/partials，重建一次，再回来出片。

## 注意
- 需求简报、广度选型、规格、组件选择都以 html-mode 技能为准，不要在这里另立一套。
- 出片慢或失败时看 render 的日志（每场景抓帧帧率、ffprobe 实测时长），而不是回去改页面。
- 不改当前目录里无关的文件。
