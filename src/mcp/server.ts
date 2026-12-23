/**
 * flying-free MCP Server（stdio，JSON-RPC 2.0）。
 *
 * 定位：原子工具型 MCP——暴露 flying-free 的创作能力文档、项目脚手架、多场景组合、素材库、
 * 字幕与版本管理、截图自检和视频导出；创作推理交给宿主模型（Claude / Codex / Cursor 等），
 * 不需要给 flying-free 配模型或密钥。
 *
 * 能力：
 * - Tools（18）：项目与产物（manage_project / get_project / save_drafts / open_viewer /
 *   confirm_visual_review）、原子工具（read_skill / check_environment / read_page / update_page /
 *   synth_voice / preview_sheet / render_video）、工程管理（manage_scenes / manage_assets /
 *   manage_versions / manage_captions / build_composition）；
 * - Resources：`flying-free://skills/<id>`，直接读仓库里的 Markdown；
 * - Prompts：教学动画、产品发布片等预设创作提示词。
 *
 * 只实现 MCP 的基础协议面（initialize / tools / resources / prompts / ping），不引第三方 SDK。
 * stdout 只允许 JSON-RPC 消息；日志与调试信息一律写 stderr。
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInside } from "../shared/path-guard.ts";
import { atomicWriteFile, atomicWriteJson } from "../shared/fs.ts";
import { loadGuides, type Guide, type GuideIndex } from "../skills/index.ts";
import {
  doctorCommand,
  initCommand,
  inspectCommand,
  renderCommand,
  skillCommand,
  skillsCommand,
  voiceCommand,
  type DoctorReport,
  type InspectGroupResult,
  type InspectSheetGroupOptions,
  type SkillResult,
  type SkillsResult,
} from "../core/commands.ts";
import { CliError } from "../core/errors.ts";
import { assembleCompositionSafely } from "../core/static.ts";
import { PAGE_FILE, findVideoFile } from "../artifacts.ts";
import { PROMPTS, promptListResult } from "./prompts.ts";
import { validateArguments } from "./schema.ts";
import type { ViewerService } from "../viewer/server.ts";
import { createViewerClient } from "../viewer/client.ts";
import { ensureVideoCover } from "../render/cover.ts";
import type { VoiceSegmentInput } from "../audio/tts.ts";
import { AMBIENCE_STYLES, SFX_STYLES, generateProceduralAudio } from "../audio/procedural.ts";
import { isResolution } from "../render/specs.ts";
import {
  isSheetPreset,
  isSheetSampling,
  SHEET_MAX_FRAMES,
  SHEET_PRESETS,
  SHEET_SAMPLINGS,
  type SheetIncludeOptions,
  type SheetPreset,
  type SheetSampling,
} from "../render/sheet.ts";
import { backupValidPageBeforeChange, restorePageBackup } from "../project/backup.ts";
import {
  CompositionError,
  ensureComposition,
  readComposition,
  readSceneSource,
  removeScene,
  reorderScenes,
  sceneById,
  updateScene,
  upsertScene,
  writeComposition,
  writeSceneSource,
  type Composition,
} from "../composition/composition.ts";
import { buildTimeline } from "../composition/timeline.ts";
import {
  importAsset,
  importAssets,
  inspectAssetLibrary,
  readAssetManifest,
  registerGeneratedAssets,
  removeAsset,
  replaceAsset,
  type AssetRecord,
  type ImportAssetInput,
} from "../assets/manager.ts";
import {
  createVersion,
  listVersions,
  protectProjectBeforeChange,
  pruneVersionObjects,
  readVersion,
  restoreVersion,
  setVersionPinned,
} from "../project/versions.ts";
import { withProjectWrite } from "../project/write-coordinator.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";
import {
  CAPTIONS_FILE,
  exportCaptions,
  generateCaptionsFromNarration,
  importCaptions,
  listCaptions,
  removeCaption,
  upsertCaption,
  type CaptionsDocument,
} from "../captions/captions.ts";
import {
  ExportBusyError,
  acquireExportLease,
  type ExportLease,
} from "../project/export-coordinator.ts";
import {
  McpToolError,
  getProjectResume,
  getProjectState,
  listMcpProjects,
  normalizeProjectPath,
  readBrief,
  recordExport,
  recordQualityCheck,
  recordVisualReview,
  saveBrief,
  saveDrafts,
} from "./state.ts";
import { QUALITY_REPORT_FILE, summarizeInspect, type InspectSummary } from "../core/summary.ts";
import { PERF_FILE, readToolPerf, recordToolPerf } from "./perf.ts";

/* ───────── JSON-RPC / MCP 类型 ───────── */

export type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ResourceDefinition {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

/** 可注入的命令实现（测试替换截图 / 导出，不起 Chrome / ffmpeg）。 */
export interface McpCommands {
  doctor: typeof doctorCommand;
  skills: typeof skillsCommand;
  skill: typeof skillCommand;
  init: typeof initCommand;
  inspect: typeof inspectCommand;
  render: typeof renderCommand;
  voice: typeof voiceCommand;
}

export interface McpServerOptions {
  /** 包根目录（读模板 / 指南 / package.json）；默认按本文件位置推断 */
  packageRoot?: string;
  /** 项目相对路径的基准目录（作品目录）；默认 process.cwd()（`src/mcp/index.ts` 会传入解析后的作品目录） */
  cwd?: string;
  /** 服务端主动发送消息（进度通知）。stdio 入口把它接到 stdout。 */
  notify?: (message: JsonRpcNotification | JsonRpcResponse) => void;
  commands?: Partial<McpCommands>;
  /** 协议版本偏好（测试 / 兼容用）；默认最新支持版本 */
  protocolVersion?: string;
  /** 作品展示服务（测试注入用）；默认首次 open_viewer 时按 cwd 创建 */
  viewer?: ViewerService;
}

export interface McpServer {
  /** 处理一条已经 JSON.parse 过的 JSON-RPC 消息；通知返回 null，请求返回响应。 */
  handleMessage(message: unknown): Promise<JsonRpcResponse | unknown[] | null>;
  /** 处理一行文本（stdio 帧），返回要写回的 JSON 行（通知 / 空行返回 null）。 */
  handleLine(line: string): Promise<string | null>;
}

/* ───────── 常量 ───────── */

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const SERVER_NAME = "flying-free";

const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const readServerVersion = (packageRoot: string): string => {
  try {
    const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
};

export const SERVER_INSTRUCTIONS = `flying-free 是宿主 Agent 的可视化创作与交付工具：你像专业创作团队一样负责理解需求、与用户确认方案、做创作决策、编写页面并自主验收；flying-free 负责执行与记录——创作能力文档、项目脚手架、已确认创作方案与方向草稿持久化、多场景组合、素材库、字幕与版本管理、上一次有效作品备份、多帧截图自检、视频导出和作品展示与自助交付。MCP Server 不运行另一个大模型，也不需要给 flying-free 配置模型或密钥。

**执行总则（高优先级）：验收通过即收敛。** 普通视频默认只检查目标交付画幅，使用一次 standard 整体自检并实际查看返回图片。已有有效自检结果直接复用，未发生修改不重复检查。只修复实际影响交付的问题。open_viewer 用于提供链接，不要求测试通用播放器。除非用户要求、作品包含需验证的交互或存在具体异常，否则不启动浏览器验证。浏览器工具不可用时停止排障，不自行编写验证脚本。导出技术检查通过后立即交付。

默认执行路径：用户确认方案 → 检查环境 + 按需读取能力文档 → manage_project → 创作完整页面（单页 update_page → preview_sheet；多幕 manage_scenes → build_composition 已包含自检）→ 查看 standard 拼图 + summary 审计结果 → 是否存在实际问题？P0 / P1 集中修复并必要复检；仅 P2 不追加修改；无问题立即结束验收 → confirm_visual_review → open_viewer（获取并提供预览链接）→ 用户需要视频时 render_video → technicalCheck → 交付。保留方向选择、方案确认、内容准确性、视觉设计、动画确定性要求，不减少创作投入；初版通过基础检查后可提前提供预览，已经取得有效链接不重复打开。

**验收责任按交付类型分流**：普通视频必须完成四层自动审计、实际查看截图拼图、内容 / 构图 / 首尾 / 转场检查，有旁白字幕则检查音画同步；交互作品还必须验证作品自身核心交互；用户明确要求实测时按要求验证。Viewer 播放、暂停、拖动、分镜跳转不主动验证（通用功能由框架已有测试负责），普通视频不限制时长、画幅和是否有声；对明显的动态异常、音画异常仍做针对性验证，不把静态拼图当作连续播放的证明。open_viewer 用于提供作品预览与交付链接，不是触发浏览器自动化测试。

**浏览器失败停止规则**：只有交互作品需要验证核心操作、用户明确要求实测、或存在具体播放异常时才使用浏览器工具。浏览器工具不可用、缺少扩展、连接失败或超时，第一次失败即停止浏览器排障；不切换其他浏览器自动化方案、不安装依赖、不分析 Viewer 编译产物、不自行编写 CDP / Playwright 或其他验证脚本。继续完成可独立验证的工作，明确说明必要但未验证的项目，不将其标记为通过；工具不可用不等于作品有缺陷，已经确认的作品功能缺陷仍须修复。

**多画幅**：创作时保持多画幅响应式能力；验收时只检查用户实际要求交付的画幅——单画幅交付只检查该画幅，多画幅交付每个目标画幅分别检查一次、主画幅最后检查，不主动追加竖屏 / 方形等无关检查。canvas 是 preview_sheet / inspect 的顶层参数；groups 只组合同一画幅的整体与局部，不能按组指定不同画幅。

工作方式：先理解，再创作；需求确认面向用户，质量检查是 Agent 自己负责的。
- 先理解需求、整理已有信息。用户明确要求制作某个作品，不代表作品的核心方向与完整需求已经明确。**「主题明确」不等于「内容方向明确」**：用户说了要讲什么对象，不代表说了重点讲这个对象的哪一面。只要讲解重点还没确定，就必须先给方向——给 2–3 个差异明显的文字方向（每个一句话说清切入角度与讲什么），标出推荐，说明你建议的默认值，然后停止等待用户选择。规格齐全也不能替代内容方向：例如「科普暗鹰远程高超音速武器，20 秒视频，用 MiniMax TTS 生成旁白」虽然时长、画幅、旁白都定了，仍然必须先给方向（如「不只是快」讲飞行原理 /「前世今生」讲项目历程 /「神话与现实」讲技术局限）；「猫咪大科普，20 秒视频」「做个土豆种植视频，20 秒」「做一份 PPT」「帮我做个产品宣传片」同理。
- 内容方向明确的情形（不必再给方向，直接进入方案确认）：用户已明确讲解重点、提供了完整脚本或明确参考、只要求修改已有作品、或明确授权「你决定，直接做 / 不用问我」。
- 提出问题后停止，等待用户回复。在内容方向明确之前，不创建项目、不编写完整页面、不制作视觉草稿、不调用高成本生成或渲染工具——在产生高成本内容之前先消除高成本的不确定性。
- 区分两个层次：前期**文字内容方向**（讲什么、从哪个角度讲）在重点未定时必须主动提供；后期**视觉设计草稿**（同一内容的不同画面风格，用 save_drafts 出真实 HTML）才是按需生成——「默认精心做好一个版本」只针对视觉草稿，不能用来跳过内容方向选择。
- 能推断的主动推荐默认值，真正影响创作方向的才问。内部区分四类需求信息：用户已明确（直接采用、不重复询问）；用户已选择（记录为已确定）；Agent 推荐默认值（在最终方案中展示、允许修改）；必须补充的信息（如产品宣传片缺少产品信息，主动询问、不编造）。不同作品类型有不同需求清单，例如视频（主题、内容、受众、时长、风格、画幅、声音、交付形式）、PPT（用途、听众、页数、结构、素材）、教学动画（教学对象、知识点、难度、教学目标、演示方式）、交互页面（使用场景、核心功能、交互逻辑、数据来源、设备适配）、数据可视化（数据来源、分析目的、指标、图表表达、交互需求）、海报（使用场景、尺寸、文案、素材、视觉风格）。这些是内部需求清单，不是让用户填写的调查问卷。
- 生成前统一确认一次完整方案。内容方向明确后（讲解重点已定、给了完整脚本或用户授权自定），不要直接开始制作：先用自然对话汇总一份完整创作方案——规格（作品形式、时长、目标观众、视觉风格、画面比例、分辨率、声音设计、素材来源、交付内容）与预计内容安排（时间 / 内容 / 画面设计），并标明哪些是 Agent 推荐的默认值，请用户确认开始或调整任意内容。用户确认后再进入创作。
- 最终确认的例外：用户明确说「你自己决定，直接做」「不用问我，按推荐方案做」→ 跳过方向选择与确认，自主完成；用户只要求修改已有作品（如「把第三幕字幕放大一点」）→ 直接修改并复检，不重新确认需求；整个作品改成另一种内容方向 → 重新给方向 / 重新确认发生变化的核心需求；用户在最终确认时说「改成横屏，加上旁白」→ 更新方案，不从头重新询问所有问题；说「改成横屏，直接开始」→ 视为已经授权执行。
- 方案确认后，用 manage_project 一次完成建项目与保存已确认的创作方案：传 project（ASCII 目录名或绝对路径；目录名即项目 id）以及 canvas / title，并带上方案字段与 confirmed: true（用户明确授权直接做的传 confirmedBy: "delegated"）；尽量写清规格、contentPlan（时间 / 内容 / 画面设计）、requirements、defaults（Agent 推荐默认值）、openQuestions 等。确认之前不要 update_page。manage_project 不触发确认弹窗、不是状态机；需求变化时再次调用 manage_project 只更新传入字段——已确认方案若被改动却没有重新传 confirmed: true，服务端会自动清除确认状态。
- 方案确认之后，其余具体创作决策（叙事结构、镜头语言、配色、字体、间距、分镜时间分配、动画实现方式、技术方案、自检与排版修正）由你主动做好，不转嫁给用户；用户只参与内容方向和方案确认这类有意义的决策，不需要参与每一次技术决策，也不需要不断回复「继续」。没有“先选一个场景模板照着排版”的步骤：由你根据主题设计内容结构与视觉方案。
- 默认精心做好一个版本：这里只针对视觉设计草稿（内容方向见上）。只有用户对风格没有把握、明确要求多个视觉方向、或对当前风格不满意时，才用 save_drafts 保存 2 个左右差异明显的方向（每个都是真实可预览的 HTML）。
- 写页面时同时考虑多种交付规格（比例 16:9 / 9:16 / 1:1 / 4:5 × 分辨率 720P / 1080P / 2K / 4K）的响应式布局：用 vw / vh / vmin、flex / grid、clamp() 等流式单位，不写死像素坐标；让用户可以在作品页切换比例和分辨率实时预览。创作时保持多画幅兼容；验收时只检查用户实际要求交付的画幅（见上）。
- 默认路径：简单作品单页（read_page / update_page 写单文件 page.html）；分幕作品或多幕作品用多场景工程——用 manage_scenes 维护 composition.json 与 scenes/<id>.html（list / read / upsert / update / write_source / reorder / remove / configure），再用 build_composition 组装 page.html。**build_composition 默认组装成功后自动按 standard 档自检并返回 inspect 与拼图**（只组装不自检传 inspect: false；可传 inspect 对象自定义，如 { timesMs: [...] }）。改一幕只写该幕源码，不重写其他场景；重新组装会覆盖生成的 page.html，所以持续修改应改 scenes/、captions/ 或 composition 后再组装。durationMode=extend 时旁白变长自动延长本幕并顺延后续场景；fixed 遇冲突显式返回，不压缩不截断。结构化修改前会自动留存整项目版本。作品级公共资源可放 shared/theme.css（全局主题，不按场景作用域化）、shared/motion.js（场景脚本前执行的公共 JS）、shared/symbols.svg（SVG symbol，组装为隐藏容器，各幕可用 <use href="#id"> 复用），build_composition 自动内联。
- 素材（图片 / 视频 / 音频 / 字体）由宿主自行生成或获取后，通过 manage_assets.import 复制进项目并登记稳定 id；多项新素材一次用 manage_assets.import_batch 原子入库（失败时 manifest 与文件保持不变）。replace 保留 id 与全部引用；list / inspect 查缺失、哈希不一致与未登记引用。flying-free 不内置图像 / 视频生成模型，也不保存模型参数或密钥。
- 默认路径：旁白与字幕同步生成。旁白用 synth_voice（按最终文案用 segments 一次批量合成；每句可带 caption 上屏字幕文案与 sceneId 场景归属；默认按实测时间自动生成 captions/captions.json，旁白与字幕共用一份创作数据；只有只重做旁白且要保留已有手工字幕时传 generateCaptions: false；生成或复用的音频自动登记到素材清单）；配乐与音效在 composition 的 music / sounds 中声明并随 build_composition 进入统一时间轴，可用 synth_audio（ambience 配乐 / sfx 音效，确定性 WAV，自动登记素材库）程序化生成后再引用其 path。字幕也可用 manage_captions 继续改（手工 upsert、按旁白 generate、import / export SRT/VTT），再经 build_composition 进入画面 overlay 与导出时间轴；手工改字不重跑 TTS。
- 整项目版本与页面恢复用 manage_versions：create 手动快照、list / read 查看、restore 恢复整版（恢复前自动留存当前状态）、pin / unpin、prune；action: "restore_page" 恢复上一次有效作品备份到 page.html（只保留最近一份通过自检或已导出过的作品备份，不恢复素材与场景源码）。版本覆盖源码 / composition / scenes / 页面 / 素材 / 旁白 / 字幕 / 方案，不含 MP4 与 .ff 缓存；恢复以整项目为单位，不支持只恢复单场景。
- 生成后按收敛规则完成质量闭环：默认 standard + summary，不主动追加 CLI lint / timeline / check 或自定义静态检查；已有明确错误线索时允许针对性诊断。一次写出完整页面，按已确认方案直接制作，不重复规划；同类旁白批量合成测时，仅重做超时或读错片段。只修复实际影响交付的 P0（报错、无法播放、知识错误、缺失约定内容、导出失败）和 P1（截断、明显重叠、异常空白转场、明显音画不同步、字幕可读性）；P2（配色、阴影、高光、装饰与非必要节奏微调）标准档不主动追加。预算上限不是目标次数（quick：初始整体 1 / 修复最多 1 轮 / 导出 1；standard 默认：1 / 最多 2 轮 / 1；refine：1 / 最多 4 轮 / 1），第一轮没有实际问题时修改次数为零；同一问题两轮未解决改用稳定简化实现，仍有阻塞时如实说明。优先复用已有有效结果：build_composition 已自动完成整体自检时直接使用结果、不再调用 preview_sheet；页面、依赖、目标画幅未变且检查已通过不重复整体检查；需要更多诊断字段优先读取 .ff/quality-report.json，不为切换详细度重新截图；确实存在未覆盖的关键画面合并为一次定点补查；修改导致整体记录过期时执行一次必要整体复检，整体复检已覆盖修改位置不再额外定点检查；有意设计的黑场或非阻塞警告查看对应画面、确认合理后结束；coverageComplete 为 false 时结合本次全部返回拼图及已有报告判断（例如汇总采样只显示覆盖 1/4 个转场、但独立转场拼图实际已覆盖 4/4，视为已覆盖），不能仅因 coverageComplete 为 false 就重新截图。不主动追加 CLI 静态检查、额外画幅、Viewer 通用播放器测试、浏览器验证脚本或重复导出，也不把内部检查过程讲给用户。
- preview_sheet 提供与导出相同渲染路径的画面，必须实际查看图片：默认路径是不传任何采样参数时直接按 standard 档自检、默认 detail: \"summary\"（已有有效结果直接复用，见上）；也可以显式传 preset（quick / standard / refine），它会按页面实际情况自动降级（没有声明 window.__ff.scenes 或只有一幕就跳过转场组，转场边界过多自动拆成多组），降级原因写在 presetNotes 里，看到 notes 直接用结果继续，不要回头排查参数。整体检查也可以用 sampling=uniform 的 frames 或 sampling=scenes / transitions（最多 24 帧；30 秒视频优先 9–12 帧），修复后按需用互斥的 timesMs（1–24 个）复检局部或再跑一次整体检查（整体复检已覆盖修改位置就不再额外定点检查）；同轮需要整体与局部时用 groups 一次打开作品页（最多 8 组，每组分别返回拼图与独立输出路径；canvas 仍是顶层参数，不能按组指定不同画幅）。问题处局部截图会作为独立图片内容接在拼图之后返回（issues 里的 cropIndex 对应第 cropIndex+1 张），不用自己再写截图脚本。整体检查同时运行 engineering / layout / timeline / render 四层自动审计并写入 quality；自动审计和图片通过都不能替代视觉验收（visualReviewRequired 始终为 true）。scenes / transitions 采样要求页面声明 window.__ff.scenes，且不能与 frames / timesMs 混用。定点检查默认写 preview-detail.jpg，不刷新 quality，不能替代最终整体复检；定点通过但整体过期时仍须整体复检。coverageComplete 为 false 时结合本次全部返回拼图与已有报告判断（例如汇总只显示 1/4 转场但独立转场拼图已覆盖 4/4，视为已覆盖），不能仅因此重新截图。实际看过拼图并确认无阻塞问题后用 confirm_visual_review 记录视觉验收（与当前项目指纹绑定，任何改动后自动过期）。上下文压缩或隔一段时间回来先用 get_project 传 detail: \"resume\" 获取精简恢复摘要（briefConfirmed / durationMs / scenes / voiceReady / audioReady / compositionBuilt / quality / visualReview / remaining，附带 perf 摘要），不要重读整个工程；需要完整性能统计（各工具耗时、返回文本字符数、图片数、墙钟跨度与近似思考时间）传 detail: \"perf\" 或读取工程里的 .ff/perf.json。不要把内部检查次数、报错堆栈全部展示给用户。
- 初版通过基础检查后先用 open_viewer 交付可用预览（已经取得有效链接不重复打开）；open_viewer 只提供作品预览与交付链接，不要求测试通用播放器或触发浏览器自动化；用户已确认需要 MP4 时继续导出，不等再次确认。只对明确交付/修改需要做检查，不主动排查无关源码或额外画幅。导出前完成画面与动态检查；render_video 返回 technicalCheck（分辨率 / 帧率 / 时长 / 音轨 / 采样率实测），status=fail 时以 technical_check_failed 拒绝交付并清理临时文件，不产生新成片。技术检查通过、实测规格符合要求且无影响交付的警告时立即交付，不再主动抽帧、分析音频、测试 MP4 章节跳转或重新导出（用户明确要求的专项检查及真实异常除外）。只有发现影响交付的实际问题并修复后才重导，不因 P2 微调反复完整渲染。只有用户明确说「直接生成 MP4 / 帮我导出 / 修改后重新导出 / 不用问我，你决定」时才直接 render_video。交付时如实说明已完成项、规格与已知限制。
- preview_sheet 默认 detail: "summary"，只返回 status / durationMs / frames / coverage / issues（汇总四层阻塞问题）/ audio / visualReviewRequired；需要更多字段传 compact，完整诊断传 full。完整报告始终写到 .ff/quality-report.json，需要分析时再读。其他 MCP 工具默认返回 compact，只保留执行与验收所需字段（路径、规格、计数、覆盖、冲突、警告、quality/audit、technicalCheck 等）；需要完整诊断、原始列表或完整时间轴时传 detail: "full"。修改单个场景（manage_scenes）或单条字幕（manage_captions）可传 detail: "summary"，只返回变更摘要、总时长 / 数量与冲突，不重复返回完整 composition / timeline / 全部字幕；旧调用不传 detail 时保持原契约。read_skill 默认返回摘要、关键点与 Resource URI，需要完整原文或边界规则时传 detail: "full"（或读取对应 Resource），不要额外翻框架源码。
- 默认路径：工具默认用 MCP，CLI 兜底（仅当 MCP 不可用，或需要 lint / timeline / check 等终端诊断时用 CLI：flying-free lint / timeline / build / check / render）。能力文档优先直接读已安装的 flying-free Skill 文件（SKILL.md 与 references/*.md）；未安装 Skill 时再用 read_skill（省略 name 列出全部文档，传 name 读摘要，完整原文传 detail: \"full\"）或对应 Resource。同一操作不重复调用 MCP 和 CLI；操作同一工程时用明确的绝对路径；CLI 不写入正式质量、视觉验收和导出记录。MCP 默认或 summary 精简返回足够判断时不要拉整份诊断。
- 作品页面保持自助交付：用户可以在作品页面里自己选择比例 / 分辨率、导出 MP4，或下载离线 HTML / 作品 ZIP / 源码 ZIP，不要求再回对话确认。Viewer 只承载只读预览与交付，不接收创作指令；修改回到本对话用 Agent 工具完成。不要把内部检查的技术细节全部展示给用户。
- 用户要改已有作品时直接 read_page → update_page（传 old_text / new_text）修改并重新 preview_sheet，不需要重新确认需求或方向（除非核心需求发生变化）。多场景作品用 manage_scenes.read → write_source / update 只改受影响的幕 → build_composition（默认自动自检）；字幕用 manage_captions 改后重新组装。覆盖已通过自检或已导出的 page.html 前会自动保留一份上次有效作品备份（只留最近一份，中间修改不备份）；如果改坏了或用户说想回到上一版，用 manage_versions 的 action: "restore_page" 恢复后重新 preview_sheet；需要回退整个工程时用 manage_versions 的 action: "restore" 恢复整版后再复检。

建议步骤（可按需跳过或调整顺序）：
1. check_environment 确认 inspect / render 是否可用；按任务需要读取创作能力文档：已安装 Skill 时直接读 Skill 文件，未安装时用 read_skill（省略 name 列出全部文档，传 name 读摘要，完整原文传 detail: "full"），不必全部读完，也不要为同一规范重复读取原文。
2. manage_project 一次建项目并保存最终确认的创作方案（project 用 ASCII 目录名；confirmed: true，授权直接做的传 confirmedBy: "delegated"）。
3. 需要旁白时先按最终文案用 synth_voice 的 segments 一次批量合成：默认 Edge TTS，先以 rate 0.95、zh-CN-YunxiNeural 避免系统朗读的赶促感；默认同步生成字幕，拿到真实 durationMs / startMs 后再写页面。之后简单作品用 update_page 写单文件自包含的 page.html（改稿先 read_page 再用 update_page 精确替换）；多幕作品用 manage_scenes 维护 scenes/ 与 composition.json，宿主生成或获取的图片 / 视频 / 音频用 manage_assets.import / import_batch 入库，再用 build_composition 组装 page.html（默认组装成功后自动自检并返回 summary 与拼图；只需要组装传 inspect: false），按多画幅响应式规范编写。
4. preview_sheet 单独整体截图自检时，省略采样参数即默认 standard + summary（也可显式传 preset：quick 快速看一遍，refine 补问题处局部截图），它会按页面情况自动降级 / 拆组，降级原因见 presetNotes。直接查看返回的拼图与局部截图，并核对 summary 的 status / coverage / issues（已汇总 engineering / layout / timeline / render 四层全部阻塞问题）/ audio（需要完整 quality / audit / layoutIssues / audioTracks 时先读 .ff/quality-report.json，或传 detail: "compact"）与字幕时间。已有有效结果直接复用：build_composition 已自动自检则直接用结果；页面、依赖、目标画幅未变不重复检查；coverageComplete 为 false 时结合全部返回拼图与已有报告判断。只修 P0 / P1 实际影响交付的问题，集中修改受影响片段；修改使整体记录过期时做一次必要整体复检，已覆盖修改位置不再额外定点检查；同轮需要整体与转场等局部时用 groups 一次覆盖（最多 8 组，canvas 是顶层参数），不为 P2 细节重开循环。仅整体检查写 preview.jpg 并更新 quality，页面报错或外网拦截未清不能交付。转场等局部用 timesMs 定点复看，不把局部合格当作整体验收。自动审计通过仍必须实际看图，确认后用 confirm_visual_review 记录视觉验收。按档位与问题优先级收敛，通过即交付。
5. open_viewer 取得作品页面只读预览与交付链接交给用户；它在交付链路中只负责提供预览与链接，不要求测试通用播放器或启动浏览器自动化。用户在页面里预览、切换比例 / 分辨率、导出 MP4、下载离线 HTML / 作品 ZIP / 源码 ZIP，页面会自动刷新作品、方向、资料与交付文件；修改回到本对话用 Agent 工具完成；已取得有效链接不重复打开。
6. 仅当用户明确要求直接导出时调用 render_video 导出 MP4（需要项目已有 page.html，会校验 Chrome / ffmpeg 等环境；可按 canvas / resolution 指定规格）；按返回的 technicalCheck 与实测规格（宽高、fps、时长、字节数）汇报，技术检查通过、规格符合要求且无影响交付的警告时立即交付，不追加音频分析、抽帧或 MP4 章节跳转测试（用户明确要求的专项检查及真实异常除外）。
7. 随时用 get_project 恢复项目上下文与已确认需求（省略 project 时列出历史项目）：传入 project 返回客观事实（brief、artifacts：page / video / drafts、quality：checked / errors / audit、composition / timeline、assets、versions、fingerprint、previewUrl），不规定下一步做什么。

项目默认放在作品目录 ~/flying-free（环境变量 FLYING_FREE_HOME > settings.json 里保存的 workCwd > 默认）；工具里的 project 参数可写相对作品目录的项目名，也可直接传绝对路径。open_viewer 的展示服务是独立共享的本地后台服务（默认优先监听 127.0.0.1:31415，端口被占用时自动使用备用端口并保持复用；同机多个 Agent 共用同一个服务和作品库，关闭 Agent 后仍可访问），按需启动；可用 npx flying-free viewer status / stop 查看或停止。

不维护五阶段状态机或待确认决定：按用户意图直接调用对应工具即可。

Resources 提供同一份创作规范：flying-free://skills/<id>（overview、creation、direction、visual-design、motion-design、html-protocol、animation、interaction、content-accuracy、quality-check）；read_skill 也能读取同样内容。`;

/* ───────── 输入校验辅助 ───────── */

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const invalidArgs = (message: string): CliError => new CliError(message, { code: "INVALID_ARGS" });

const requireString = (args: Record<string, unknown>, key: string): string => {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidArgs(`参数 ${key} 需要是非空字符串`);
  }
  return value;
};

const optionalString = (args: Record<string, unknown>, key: string): string | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidArgs(`参数 ${key} 需要是字符串`);
  return value;
};

const optionalPositiveInt = (args: Record<string, unknown>, key: string): number | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw invalidArgs(`参数 ${key} 需要是正整数`);
  }
  return value;
};

const optionalIntegerArray = (args: Record<string, unknown>, key: string): number[] | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "number" || !Number.isInteger(item))) {
    throw invalidArgs(`参数 ${key} 需要是整数数组`);
  }
  return value as number[];
};

const optionalBoolean = (args: Record<string, unknown>, key: string): boolean | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalidArgs(`参数 ${key} 需要是布尔值`);
  return value;
};

const optionalNumber = (args: Record<string, unknown>, key: string): number | undefined => {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidArgs(`参数 ${key} 需要是数字`);
  return value;
};

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** 导出进度 → 0–100 的整体百分比（渲染帧占大头，编码 / 核对收尾）。 */
const exportPercent = (progress: { phase: string; done: number; total: number }): number => {
  if (progress.phase === "render") {
    const ratio = progress.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : 0;
    return Math.max(2, Math.min(92, Math.round(2 + ratio * 90)));
  }
  if (progress.phase === "encode") return 95;
  if (progress.phase === "probe") return 99;
  return 1;
};

/* ───────── 项目文件辅助 ───────── */

const STATE_FILE_MESSAGE = "不能通过 MCP 修改 .project.json 或 .ff/ 下的状态文件";

const PROTECTED_PAGE_FILES = new Set([
  ".project.json",
  "brief.json",
  "drafts.json",
  "research.json",
  "assets/narration.json",
  "composition.json",
  "assets/manifest.json",
  "captions/captions.json",
]);

const isProtectedSource = (normalized: string): boolean =>
  normalized === "scenes" || normalized.startsWith("scenes/");

const assertPagePath = (normalized: string): void => {
  if (
    normalized === ".ff" ||
    normalized.startsWith(".ff/") ||
    PROTECTED_PAGE_FILES.has(normalized) ||
    isProtectedSource(normalized)
  ) {
    throw new CliError(STATE_FILE_MESSAGE, {
      code: "invalid_path",
      hint: "状态与结构化数据请使用对应工具保存；页面写入仅用于 page.html、草稿和公开素材。",
    });
  }
};

const resolveProjectDir = async (cwd: string, project: string): Promise<string> => {
  const dir = resolve(cwd, project);
  const info = await stat(dir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${dir}`, {
      code: "no_project",
      hint: "先调用 manage_project 建项目，或检查 project 路径（相对作品目录，默认 ~/flying-free；也可传绝对路径）。",
    });
  }
  return dir;
};

const projectFile = async (projectDir: string, relativePath: string): Promise<string> => {
  try {
    const root = await realpath(projectDir);
    const target = await resolveInside(projectDir, relativePath);
    const normalized = relative(root, target).replaceAll("\\", "/");
    assertPagePath(normalized);
    return target;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(error instanceof Error ? error.message : String(error), {
      code: "invalid_path",
      hint: "path 必须是项目目录内的相对路径，例如 page.html 或 assets/diagram.svg",
    });
  }
};

/** 只读解析：允许读取 composition / manifest / 场景源码，不经过写入保护。 */
const projectReadFile = async (projectDir: string, relativePath: string): Promise<string> => {
  try {
    const root = await realpath(projectDir);
    const target = await resolveInside(projectDir, relativePath);
    const normalized = relative(root, target).replaceAll("\\", "/");
    if (normalized === ".ff" || normalized.startsWith(".ff/")) {
      throw new CliError(STATE_FILE_MESSAGE, { code: "invalid_path" });
    }
    return target;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(error instanceof Error ? error.message : String(error), { code: "invalid_path" });
  }
};

/* ───────── 工具 schema ───────── */

const PROJECT_PROP = { type: "string", description: "项目目录：相对作品目录（默认 ~/flying-free）的项目名，或绝对路径；由 manage_project 创建或更新" } as const;
const DETAIL_PROP = {
  type: "string",
  enum: ["compact", "full"],
  description: "返回详细度：默认 compact，只保留执行与验收所需信息；需要完整诊断或原始文档时传 full",
} as const;

const DETAIL_WITH_SUMMARY_PROP = {
  type: "string",
  enum: ["summary", "compact", "full"],
  description:
    "返回详细度：默认 compact；修改单个场景 / 字幕时可传 summary 只返回变更摘要与时长 / 数量 / 冲突；需要完整诊断或原始记录时传 full",
} as const;

type ToolDetail = "summary" | "compact" | "full";

const detailOf = (args: Record<string, unknown>): ToolDetail => {
  const value = optionalString(args, "detail");
  if (value === undefined) return "compact";
  if (value === "summary" || value === "compact" || value === "full") return value;
  throw invalidArgs("detail 可选 summary / compact / full");
};

const INSPECT_DETAIL_PROP = {
  type: "string",
  enum: ["summary", "compact", "full"],
  description:
    '返回详细度：默认 summary（只回状态、覆盖、问题清单与音频计数，适合日常验收）；需要进一步判断传 compact；完整诊断传 full。完整报告始终保留在工程目录 .ff/quality-report.json',
} as const;

type InspectDetail = "summary" | "compact" | "full";

const inspectDetailOf = (args: Record<string, unknown>): InspectDetail => {
  const value = optionalString(args, "detail");
  if (value === undefined) return "summary";
  if (value === "summary" || value === "compact" || value === "full") return value;
  throw invalidArgs("detail 可选 summary / compact / full");
};

interface SkillDigest {
  summary: string;
  keyPoints: string[];
}

/** 面向工具调用的稳定摘要；完整规范始终通过 detail:"full" 或 MCP Resource 读取。 */
const SKILL_DIGESTS: Record<string, SkillDigest> = {
  overview: {
    summary: "Flying Free 的入口流程、验收分流、停止条件与交付约定。",
    keyPoints: [
      "先确认完整创作方案，再初始化项目并保存 brief",
      "验收通过即收敛：普通视频一次 standard 整体自检并实际看图，已有有效结果直接复用",
      "只修 P0 / P1 实际影响交付的问题；open_viewer 用于提供链接，不要求测试通用播放器",
      "导出技术检查通过且规格符合、无影响交付的警告时立即交付",
    ],
  },
  creation: {
    summary: "从需求理解、方案确认到制作与验收的完整创作方法。",
    keyPoints: [
      "只向用户确认影响内容方向与交付的核心信息",
      "主题明确不等于内容方向明确：讲解重点未定时必须先给 2–3 个文字方向等用户选",
      "默认精心做好一个版本只针对视觉设计草稿，不能用来跳过内容方向选择",
      "按验收收敛规则修复实际问题，不反复重写已修好的页面",
    ],
  },
  direction: {
    summary: "创意导演与叙事：从传播目标、核心创意到分镜和节奏。",
    keyPoints: [
      "先明确观众看完应理解或感受到什么",
      "用连续叙事组织场景，不只是把文字做成动画",
      "转场与镜头运动必须服务于信息关系",
    ],
  },
  "visual-design": {
    summary: "视觉设计：艺术方向、层级、色彩、字体与多画幅响应式布局。",
    keyPoints: [
      "用字号、留白和对比建立清晰信息层级",
      "使用流式单位适配 16:9、9:16、1:1 与 4:5",
      "同一视觉系统内控制强调色和装饰元素数量",
    ],
  },
  "motion-design": {
    summary: "动态设计：用运动表达叙事关系、空间与节奏。",
    keyPoints: [
      "每个运动都要有叙事理由，避免廉价随机动效",
      "转场保持主体或空间连续，减少无意义闪烁",
      "导出需要确定性，动画必须能按时间轴精确定位",
    ],
  },
  "html-protocol": {
    summary: "页面协议：page.html 的自包含、画幅、时长、audit 与音频声明。",
    keyPoints: [
      "页面单文件自包含，不引用外网资源",
      "声明 window.__ff.meta 与 window.__ff.scenes 时必须与时间轴一致",
      "使用 seek 驱动动画，确保预览和逐帧导出一致",
    ],
  },
  animation: {
    summary: "动画与时间轴规范：渲染器如何推进时间，以及确定性红线。",
    keyPoints: [
      "推荐用确定性的 seek(t) 驱动分幕和关键画面",
      "避免依赖真实时钟、随机数或不确定的网络状态",
      "动画结束点与转场边界应能被预览时间轴准确定位",
    ],
  },
  interaction: {
    summary: "交互与自动演示：状态模型、手动控件和可重复的自动演示。",
    keyPoints: [
      "明确手动操作与自动演示的优先级和切换方式",
      "控件需要可见状态与即时的操作反馈",
      "任何演示状态都应能按时间跳转并恢复",
    ],
  },
  "content-accuracy": {
    summary: "内容准确性：教学、科研、商业与高风险主题的事实和引用要求。",
    keyPoints: [
      "区分事实、推断、估计与观点，不编造数据",
      "高风险内容采用审慎措辞并明确限制",
      "关键数字、概念和引用在交付前逐项核对",
    ],
  },
  "quality-check": {
    summary: "自检、修改与验收权威细则：验收责任分流、复用已有结果、修复预算、多画幅与导出检查。",
    keyPoints: [
      "普通视频默认只检查目标交付画幅，使用一次 standard + summary 整体自检并实际查看返回图片",
      "已有有效自检结果直接复用，未发生修改不重复检查；只修复 P0 / P1 影响交付的问题",
      "open_viewer 用于提供链接；除交互验收、用户要求实测或具体异常外不启动浏览器验证，工具不可用时第一次失败即停止排障",
      "导出 technicalCheck 通过且无影响交付的警告时立即交付，不追加抽帧、音频分析或 MP4 章节跳转测试",
    ],
  },
};

const compactAsset = (asset: AssetRecord): Record<string, unknown> => ({
  id: asset.id,
  path: asset.path,
  kind: asset.kind,
  bytes: asset.bytes,
  ...(asset.width === undefined ? {} : { width: asset.width }),
  ...(asset.height === undefined ? {} : { height: asset.height }),
  ...(asset.durationMs === undefined ? {} : { durationMs: asset.durationMs }),
  ...(asset.tags === undefined ? {} : { tags: asset.tags }),
});

const countAssets = (assets: readonly AssetRecord[]): Record<string, number> => {
  const counts: Record<string, number> = { image: 0, video: 0, audio: 0, font: 0, other: 0 };
  for (const asset of assets) counts[asset.kind] = (counts[asset.kind] ?? 0) + 1;
  return counts;
};

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "check_environment",
    description: "检查本机依赖：Node、Chrome（截图自检 inspect 需要）、ffmpeg / ffprobe（导出 MP4 需要）、Skill 文档目录与 Viewer 前端。返回 inspect.ok / render.ok 与缺失项提示。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_skill",
    description:
      "读取创作能力文档。已安装 flying-free Skill 时优先直接读 Skill 文件（SKILL.md 与 references/*.md）；未安装 Skill 或需要索引时用本工具：省略 name 列出全部能力文档（id、标题、说明：overview / creation / direction / visual-design / motion-design / html-protocol / animation / interaction / content-accuracy / quality-check），传 name 读取该文档：默认返回 summary、keyPoints 与 Resource URI；需要完整原文或边界规则时传 detail: \"full\"。验收规则以 quality-check 为权威来源；页面协议与动画技术是硬约束，导演、视觉、动态等文档用于提升创作质量。按任务需要读取，不必全部读完，普通任务不要求通读全部参考文档，也不要额外翻框架源码。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "能力文档 id；省略时列出全部能力文档" },
        detail: DETAIL_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: "manage_project",
    description:
      "创建 / 更新 flying-free 项目并保存已确认的创作方案：默认一次调用完成建项目与保存 brief。project 是项目目录（相对作品目录默认 ~/flying-free，或绝对路径）且目录名即项目 id（ASCII，以字母或数字开头，只含字母数字 . _ -）。首次建项目只需 project（可选 canvas / title）；同时传入 summary、audience、format、resolution、durationSec、style、audio、contentPlan、requirements、defaults、openQuestions、confirmed 等方案字段时一并写入 brief.json，作为后续制作与验收依据：用户确认完整方案后传 confirmed: true；用户明确授权直接做的传 confirmedBy: \"delegated\"。确认之前不要写页面。已有项目只更新传入字段（省略 canvas 保持原画幅），不覆盖已有页面。不触发确认弹窗、不是状态机；已确认方案若被改动却没有重新传 confirmed: true，服务端会自动清除确认状态。返回项目与方案客观状态。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画幅；新建时省略为 16:9，已有项目省略保持原值，之后可在作品页切换" },
        title: { type: "string", description: "项目 / 作品标题（成片命名用，建议 8–20 字：主体 + 形式）" },
        summary: { type: "string", description: "一句话需求总结（含用户选定的内容方向）" },
        audience: { type: "string", description: "目标受众 / 学段" },
        format: { type: "string", description: "作品形式：交互页面 / 科普动画短视频 / PPT / 海报 等" },
        resolution: { type: "string", description: "目标分辨率，如 1080P / 2K / 4K" },
        durationSec: { type: "number", description: "视频时长（秒）" },
        style: { type: "string", description: "视觉风格（如 趣味扁平插画、明快配色、动态标注）" },
        audio: { type: "string", description: "声音设计（如 无旁白，以动态字幕讲解 / 中文旁白 + 轻配乐）" },
        contentPlan: {
          type: "array",
          description: "预计内容安排（分幕 / 章节 / 页面结构）：每项含时间或顺序、内容、画面设计",
          items: {
            type: "object",
            properties: {
              time: { type: "string", description: "时间范围，如 0–3s；分页 / 章节可省略" },
              title: { type: "string", description: "小节标题（可选）" },
              content: { type: "string", description: "这一幕 / 这一节的内容" },
              visual: { type: "string", description: "画面设计 / 交互方式" },
            },
            required: ["content"],
            additionalProperties: true,
          },
        },
        requirements: { type: "array", items: { type: "string" }, description: "需求要点列表（用户已明确 / 已选择的内容，不含 Agent 自己推断的）" },
        defaults: {
          type: "array",
          items: { type: "string" },
          description: "Agent 推荐的默认值（用户未明确指定、但已在最终方案中展示并获确认，如「画面比例：9:16 竖屏」「目标观众：大众」）",
        },
        openQuestions: { type: "array", items: { type: "string" }, description: "仍待用户补充的信息（必须项缺失时记录，不要编造）" },
        notes: { type: "string", description: "补充说明 / 已知限制" },
        deliverables: { type: "array", items: { type: "string" }, description: "交付内容（如 可播放作品页、可编辑 HTML、MP4）" },
        references: { type: "array", items: { type: "string" }, description: "参考资料 / 数据来源" },
        confirmed: { type: "boolean", description: "用户是否已最终确认当前完整创作方案；确认后传 true，服务端记录 confirmedAt" },
        confirmedBy: { type: "string", enum: ["user", "delegated"], description: "确认来源：user = 用户明确确认方案；delegated = 用户说「直接做 / 按推荐方案做」授权跳过确认" },
        brief: { type: "object", description: "完整需求简报对象（字段同上），也可直接传顶层字段" },
      },
      required: ["project"],
      additionalProperties: true,
    },
  },
  {
    name: "read_page",
    description: "读取项目里的页面或素材文件（默认 page.html）。修改已有页面前先读它，确保 update_page 的 old_text 是当前原文。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        path: { type: "string", description: "项目内相对路径，默认 page.html" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "update_page",
    description:
      "写入或修改项目内的页面文件（默认 page.html，UTF-8）：首次 / 整页重写传 content（单文件自包含 HTML/CSS/JS，不引外网资源）；局部改稿先 read_page，再传 old_text 与 new_text 做精确文本替换（只改受影响片段，不整页重写；old_text 必须在文件中恰好出现一次，或用 replace_all: true；没有匹配会报错并提示先读页面）。content 与 old_text/new_text 二选一。覆盖已通过自检或已导出的 page.html 前会自动保留一份上次有效作品备份。写完后用 preview_sheet 自检（多场景工程用 build_composition 组装并默认自检）。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        content: { type: "string", description: "整页写入时的完整页面内容（HTML 源码）；与 old_text/new_text 二选一" },
        old_text: { type: "string", description: "精确替换时的原文片段（需与文件内容完全一致）；与 content 二选一" },
        new_text: { type: "string", description: "替换后的新文本；传空串表示删除该片段" },
        replace_all: { type: "boolean", description: "true 时替换所有匹配；默认 false 且要求唯一匹配" },
        path: { type: "string", description: "项目内相对路径，默认 page.html" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "get_project",
    description:
      "获取项目的客观状态（不规定下一步该做什么）；省略 project 时列出作品目录（默认 ~/flying-free）下的历史项目（项目 id、标题、是否有页面 / 成片、草稿数、更新时间）。传入 project 返回 project、title、brief（含最终确认的创作方案：confirmed / confirmedBy / confirmedAt、requirements、defaults、contentPlan、openQuestions 等）、artifacts（page / video / drafts / selectedDraft）、quality（当前 page.html 是否已自检及报错数）以及已打开时的 previewUrl。随时用它恢复项目上下文与已确认需求；上下文压缩后或隔一段时间回来优先传 detail: \"resume\"，只返回 briefConfirmed / durationMs / scenes / voiceReady / audioReady / compositionBuilt / quality（automatic + stale，来自实际记录）/ visualReview / remaining，不用重读整个工程。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        detail: {
          type: "string",
          enum: ["resume", "perf"],
          description:
            "resume：只返回继续工作所需的精简摘要（briefConfirmed / durationMs / scenes / voiceReady / audioReady / compositionBuilt / quality / visualReview / remaining，并附带 perf 摘要）；perf：返回全流程性能统计（各工具耗时、返回文本字符数、图片数、墙钟跨度与近似思考时间）；不传返回完整项目状态；需要与 project 一起使用",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "confirm_visual_review",
    description:
      "记录你已经实际查看最近一次 preview_sheet 返回的拼图并完成视觉验收（在自动审计通过、你确实看过图确认构图 / 动效 / 字幕无阻塞问题之后调用；普通视频不需要额外验证通用播放器）。记录与当前项目依赖指纹绑定：页面、场景、素材、旁白、字幕或 composition 任何改动都会让确认过期。没有确认过时 get_project resume 会把 visual_review 留在 remaining，不要替用户跳过实际看图。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        note: { type: "string", description: "可选：一句话视觉验收结论" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "save_drafts",
    description:
      "保存 1 个或多个视觉设计方向草稿到 drafts/<id>.html 与 drafts.json（可选调用，随时可用，不生成待选决定）。这是「同一内容的不同画面风格」的视觉草稿，不是前期文字内容方向——内容方向在讲解重点未定时由 Agent 在对话里给出文字列表让用户选，不需要调用本工具。默认做好一个版本即可；只有用户对风格没有把握、明确要求多个视觉方向或不满意当前风格时，才保存 2 个左右差异明显的方向供对比。返回保存后的项目客观状态（artifacts.drafts / quality）。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        comparisonDimensions: { type: "array", items: { type: "string" }, description: "对比维度（可选）" },
        drafts: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          description: "方向草稿列表；id 用作文件名（字母或数字开头，只含字母数字 _ -）",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "草稿 id，如 A / B / C" },
              name: { type: "string", description: "方向名称" },
              html: { type: "string", description: "该方向完整的 HTML 页面源码" },
              description: { type: "string", description: "一句话说明风格与特点" },
              recommended: { type: "boolean", description: "是否推荐" },
              recommendReason: { type: "string", description: "推荐理由" },
              tags: { type: "array", items: { type: "string" } },
              highlights: { type: "object", additionalProperties: { type: "string" }, description: "维度名 → 一句话对比" },
            },
            required: ["id", "name", "html"],
            additionalProperties: false,
          },
        },
      },
      required: ["project", "drafts"],
      additionalProperties: false,
    },
  },
  {
    name: "open_viewer",
    description:
      "启动或复用本地作品页面（绑定 127.0.0.1，默认端口 31415；同机多个 MCP 进程共用一个地址），返回该项目的链接 previewUrl / url。把链接交给用户：左侧是项目列表（搜索、按最近更新分组），右侧以作品为中心预览——比例 / 分辨率下拉可实时切换规格、导出 MP4（导出中显示百分比，已导出规格可直接下载）、离线 HTML / 作品 ZIP / 源码 ZIP 下载、查看项目简介 / 方向 / 参考资料 / 项目文件；页面自动刷新。用户可以在页面里自助完成导出，不需要再回对话确认；页面不接收创作指令，用户仍在本对话里提出修改。本工具只负责提供作品预览与交付链接，不要求测试通用播放器或触发浏览器自动化；已经取得有效链接时不重复打开。",
    inputSchema: {
      type: "object",
      properties: { project: PROJECT_PROP },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "preview_sheet",
    description:
      "截图自检：用与导出相同的 headless Chrome 渲染路径，一次调用完成验收。**省略预设与采样参数时默认按 standard 档自检**；想显式指定或改档时传 preset：quick（整体 6 帧 + 首尾）/ standard（整体 9 帧 + 首尾 + 转场）/ refine（整体 12 帧 + 首尾 + 转场 + 问题处原分辨率局部截图），include 可按项覆盖默认值（只关一项不会连带丢掉其它默认）。preset 会按页面实际情况自动降级：没有声明 window.__ff.scenes 或只有一幕时跳过转场组，转场边界太多时自动拆成「转场 1/2」多组，降级原因写在 presetNotes 里，不要因为降级再手工排查参数。也可用 sampling 检查 uniform 等间隔、scenes 每幕代表画面或 transitions 每个边界前后（最多 24 帧），或用 timesMs 指定局部时刻，或用 groups 自定义最多 8 组。结果里 issues 是结构化问题清单（type / severity / timeMs / selector / text），照着改即可，不用自己从拼图里找；问题处局部截图会作为独立图片内容接在拼图之后返回，issues 里带 cropIndex 的问题对应第 cropIndex+1 张局部图，同时写到 preview-crop-<n>.jpg。layout 层已自动检测字幕末行孤字（caption_orphan）与疑似空白帧（possible_blank_frame，仅提示，黑场可能是刻意设计；它按「是否真的画出内容」判断，纯 CSS 画面不会被误判为空白）。整体检查默认写 preview.jpg、运行 engineering / layout / timeline / render 四层审计并记入 quality；timesMs 定点检查写 preview-detail.jpg，不刷新整体 quality。返回里的 timings 是本次自检的分阶段耗时（openMs / auditMs / shotsMs / cropsMs / sheetsMs / totalMs）。必须实际查看返回的图片再判断；自动审计通过不代表可以跳过视觉验收。默认 detail: \"summary\" 只返回 status / durationMs / frames / coverage / issues（已汇总四层阻塞问题）/ audio / visualReviewRequired，适合日常验收；需要进一步判断传 compact，完整诊断传 full。完整报告始终写到 .ff/quality-report.json，需要时再读取。可用 path 指定草稿入口。**验收通过即收敛**：普通视频默认只检查目标交付画幅（多画幅交付逐画幅各查一次、主画幅最后，不主动追加无关画幅；canvas 是顶层参数，groups 只组合同一画幅的整体与局部，不能按组指定不同画幅）；已有有效结果直接复用（build_composition 已自动自检则不再调用本工具；页面、依赖、目标画幅未变且检查通过不重复检查）；coverageComplete 为 false 时结合全部返回拼图与已有报告判断，不能仅因此重新截图；只修 P0 / P1 实际影响交付的问题，P2 微调标准档不主动追加。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        preset: {
          type: "string",
          enum: [...SHEET_PRESETS],
          description:
            "验收预设，省略且未传 sampling / frames / timesMs / groups 时默认 standard：quick（整体 6 帧 + 首尾）/ standard（整体 9 帧 + 首尾 + 转场）/ refine（整体 12 帧 + 首尾 + 转场 + 问题处原分辨率局部截图）。会按页面实际情况自动降级（无场景声明 / 单幕跳过转场，边界过多自动拆组），降级原因见 presetNotes。与 sampling / frames / timesMs / groups 互斥",
        },
        include: {
          type: "object",
          description: "preset 下各采样开关，按项覆盖预设默认（只传一项不会清掉其它默认）：overview 整体、firstLast 首尾、transitions 转场、blankFrames 空帧检测、detailCrops 问题处局部截图",
          properties: {
            overview: { type: "boolean" },
            firstLast: { type: "boolean" },
            transitions: { type: "boolean" },
            blankFrames: { type: "boolean" },
            detailCrops: { type: "boolean" },
          },
          additionalProperties: false,
        },
        sampling: {
          type: "string",
          enum: [...SHEET_SAMPLINGS],
          description: "整体采样：uniform / scenes / transitions；scenes 与 transitions 由场景时间轴决定时刻与帧数，不能与 frames 或 timesMs 混用",
        },
        frames: {
          type: "integer",
          minimum: 1,
          maximum: SHEET_MAX_FRAMES,
          description: "uniform 截几帧（默认 6，最多 24；较长作品建议 9–12）",
        },
        timesMs: {
          type: "array",
          items: { type: "integer", minimum: 0 },
          minItems: 1,
          maxItems: SHEET_MAX_FRAMES,
          description: "指定截图时刻（毫秒，1–24 个，自动排序去重）；与 frames 及 scenes / transitions 采样互斥。用于转场等局部检查，默认输出 preview-detail.jpg，不刷新整体 quality 状态",
        },
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画幅；省略按页面声明的来" },
        path: { type: "string", description: "入口页面（项目内相对路径），默认 page.html；草稿可传 drafts/A.html" },
        output: { type: "string", description: "拼图输出路径（项目内相对路径），默认 preview.jpg" },
        groups: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          description: "一次预览多组画面；与顶层 sampling / frames / timesMs 互斥。每组可单独指定整体采样或 timesMs 定点，output 省略时自动生成不冲突路径",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "分组名称，用于结果与默认文件名" },
              sampling: { type: "string", enum: [...SHEET_SAMPLINGS] },
              frames: { type: "integer", minimum: 1, maximum: SHEET_MAX_FRAMES },
              timesMs: {
                type: "array",
                items: { type: "integer", minimum: 0 },
                minItems: 1,
                maxItems: SHEET_MAX_FRAMES,
              },
              output: { type: "string", description: "该组拼图的项目内相对输出路径；默认自动生成" },
            },
            additionalProperties: false,
          },
        },
        detail: INSPECT_DETAIL_PROP,
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "synth_voice",
    description:
      "合成旁白分句并测量真实时长：默认 Edge TTS（中文纪录片口吻可用 zh-CN-YunxiNeural），可选 MiniMax / 火山引擎豆包，macOS 系统 say 可兜底。每句写成 assets/voice-<id>.mp3，并把时长、起止时间与参数更新到 assets/narration.json；生成或复用的音频自动登记到 assets/manifest.json。传 segments 可一次批量合成；每句可带 caption（上屏字幕文案，可与朗读文本不同）与 sceneId（项目有 composition.json 时自动把该句加入该幕旁白引用）。默认同步按实测时间为每句自动生成 captions/captions.json（caption 缺省用朗读文本），旁白与字幕一次录入；只有只重做旁白且要保留已有手工字幕时传 generateCaptions: false。只重做某一句时传相同的 id 与新的 text（文案和参数没变会复用已有文件，force: true 才强制重做）。先创建并写入/替换整份旁白，再把返回的 file / startMs 写入页面 window.__ff.meta.audio.voice。默认 compact 返回实测时间轴，完整诊断传 detail: \"full\"。API 密钥只从环境变量读取。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        text: { type: "string", description: "单段旁白文案；与 segments 二选一" },
        id: { type: "string", description: "单段旁白的稳定 id（字母/数字/_/-），用于后续单独重做" },
        segments: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          description: "多段旁白；每项可单独覆盖 voice / rate / pitch / volume / emotion",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "稳定 id；省略时自动分配" },
              text: { type: "string", description: "旁白文案（实际朗读文本）" },
              caption: { type: "string", description: "上屏字幕文案（可与朗读文本不同，如英文缩写、数字、单位）；省略时字幕用 text" },
              sceneId: { type: "string", description: "关联的 composition 场景 id；服务端会把该句自动加入该幕旁白引用" },
              voice: { type: "string" },
              rate: { type: "number", description: "语速倍率 0.5–2，默认 0.95" },
              pitch: { type: "number", description: "音高偏移，-12–12 半音" },
              volume: { type: "number", description: "音量倍率 0–2" },
              emotion: { type: "string", description: "情绪（MiniMax / 豆包按模型支持）" },
              model: { type: "string" },
              endpoint: { type: "string" },
            },
            required: ["text"],
            additionalProperties: false,
          },
        },
        engine: { type: "string", enum: ["edge", "minimax", "doubao", "say"], description: "引擎；省略使用 FLYING_FREE_TTS_ENGINE 或 Edge" },
        voice: { type: "string", description: "默认音色；Edge 默认 zh-CN-YunxiNeural" },
        rate: { type: "number", minimum: 0.5, maximum: 2, description: "语速倍率，默认 0.95（比原系统朗读更从容）" },
        pitch: { type: "number", minimum: -12, maximum: 12, description: "音高偏移（半音），默认 0" },
        volume: { type: "number", minimum: 0, maximum: 2, description: "音量倍率，默认 1" },
        emotion: { type: "string", description: "默认情绪；按所选模型支持" },
        model: { type: "string", description: "覆盖服务商默认模型" },
        endpoint: { type: "string", description: "覆盖服务商默认 API 地址" },
        outputDir: { type: "string", description: "项目内输出目录，默认 assets" },
        gapMs: { type: "integer", minimum: 0, maximum: 5000, description: "分句间隔毫秒，默认 120" },
        generateCaptions: {
          type: "boolean",
          description: "合成后自动生成 captions/captions.json（按实测时间；每句 caption 缺省用朗读文本）；默认 true，只有只重做旁白且要保留已有手工字幕时传 false",
        },
        force: { type: "boolean", description: "已有音频也强制重新合成，默认 false" },
        normalize: { type: "boolean", description: "单句响度处理，默认 true" },
        fallback: { type: "boolean", description: "云端引擎失败时是否用系统 say 兜底，默认 true" },
        detail: DETAIL_PROP,
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "synth_audio",
    description:
      "程序化生成配乐或音效（确定性 PCM WAV，无第三方模型 / API / 密钥）：输出到 assets/audio/ 并自动登记素材库，返回 asset（id / path / durationMs / bytes）。kind=ambience 作配乐：low-drone 低频氛围 / cinematic-pulse 电影感脉冲 / soft-synth 柔和合成器 / minimal-beat 极简节奏 / ambient-texture 环境纹理 / ethereal 空灵氛围；kind=sfx 作点缀：whoosh 掠过 / impact 撞击 / click 点击 / beep 提示 / rise 上升 / transition 转场。同参数同 seed 输出完全一致；改长度 / 强度 / 节奏 / 基频 / 音色用参数，不要写合成脚本。生成的 WAV 可在 manage_scenes.configure 的 music.path 或 sounds[].path 直接引用。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        kind: { type: "string", enum: ["ambience", "sfx"], description: "ambience 配乐 / sfx 音效" },
        style: { type: "string", enum: [...AMBIENCE_STYLES, ...SFX_STYLES], description: "声音风格（ambience 与 sfx 各 6 种，见工具说明）" },
        durationMs: {
          type: "integer",
          minimum: 100,
          maximum: 300000,
          description: "时长（毫秒）；省略按风格默认（ambience 20000；sfx：whoosh 650 / impact 800 / click 140 / beep 220 / rise 1200 / transition 1000）",
        },
        intensity: { type: "number", minimum: 0, maximum: 1, description: "调制 / 冲击强度；默认 ambience 0.4、sfx 0.75" },
        volume: { type: "number", minimum: 0, maximum: 2, description: "整体音量，默认 1" },
        pace: { type: "number", minimum: 0.25, maximum: 4, description: "节奏倍率，默认 1" },
        tone: {
          type: "number",
          minimum: 20,
          maximum: 4000,
          description: "基频 Hz；省略按风格默认（low-drone 55 / cinematic-pulse 98 / soft-synth 196 / minimal-beat 120 / ethereal 330 / impact 70 / beep 880 / rise 220 等）",
        },
        seed: { type: "integer", minimum: 0, maximum: 2147483647, description: "随机种子（噪声与随机相位），默认 42" },
        id: { type: "string", description: "素材 id（可选；同 id 默认覆盖替换并保留引用）" },
        replace: { type: "boolean", description: "同 id 或同内容已存在时是否替换，默认 true" },
        detail: DETAIL_PROP,
      },
      required: ["project", "kind", "style"],
      additionalProperties: false,
    },
  },
  {
    name: "render_video",
    description:
      "由 Agent 直接导出：把项目的 page.html 逐帧渲染并编码成 MP4（需要项目已有 page.html，并会校验 Chrome + ffmpeg + ffprobe，耗时几十秒到几分钟）。只在用户明确要求直接导出时调用（如「帮我生成一个 MP4」「直接导出」「修改后重新导出」「不用问我，你决定」）；如果只是完成作品，先用 open_viewer 把链接交给用户，用户可在作品页面里自己选比例 / 分辨率并导出，不需要等待确认后再导出。可用 canvas + resolution 指定交付规格（如 9:16 + 4k）；指定规格时默认文件名带规格后缀（如 标题-9x16-4k.mp4），不同规格独立保存、互不覆盖。返回实测宽高、fps、时长、帧数、字节数、成片路径与 technicalCheck（分辨率 / 帧率 / 时长 / 音轨 / 采样率）；status=fail 时以 technical_check_failed 拒绝交付并清理临时文件，不产生新成片。默认 compact 保留交付所需规格、警告与 technicalCheck；技术检查通过、规格符合且无影响交付的警告时立即交付，不再主动抽帧、分析音频或测试 MP4 章节跳转（用户明确要求的专项检查及真实异常除外）。导出会记录对应的页面内容（之后页面再改可判断成片是否过期）。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        output: { type: "string", description: "成片输出路径（项目内相对路径），默认按项目标题 + 规格命名" },
        canvas: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"], description: "画面比例；省略按页面 / 项目声明" },
        resolution: {
          type: "string",
          enum: ["720p", "1080p", "2k", "4k"],
          description: "清晰度档位（720P / 1080P / 2K / 4K）；与比例一起决定像素尺寸，省略按 1080P",
        },
        fps: { type: "integer", minimum: 1, maximum: 120, description: "帧率，默认 30" },
        detail: DETAIL_PROP,
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_scenes",
    description:
      "多场景源码工程的结构化入口：维护 composition.json 与 scenes/<id>.html，按幕新增、改写、排序、删除，不会重写其他场景。action=list 查看场景与时间轴；read 读某一幕源码；upsert 新增或更新一幕（新增需 html）；update 只改元信息；write_source 只改一幕源码；reorder 用 ids 重排；remove 删除一幕；configure 设置作品标题、durationMode（extend 自动随旁白扩幕 / fixed 固定片长）、fixedDurationMs、配乐 music 与音效 sounds。修改类动作可传 detail: \"summary\"，只返回 action / sceneId / 变更摘要 / durationMs / sceneCount / conflicts，不重复返回完整 composition 与 timeline；默认 compact 与 detail: \"full\" 保持原契约。简单作品仍可直接只写 page.html，不必使用多场景。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        action: {
          type: "string",
          enum: ["list", "read", "upsert", "update", "write_source", "reorder", "remove", "configure"],
        },
        id: { type: "string", description: "场景 id（read / upsert / update / write_source / remove）" },
        name: { type: "string", description: "场景名称" },
        html: { type: "string", description: "场景源码（HTML 片段或完整 HTML）；引用素材用项目根路径 assets/..." },
        durationMs: { type: "integer", minimum: 250, description: "本幕计划时长（毫秒）" },
        narration: {
          type: "array",
          description: "本幕引用的旁白 id（字符串）或 { id, atMs?, gapAfterMs? }；旁白由 synth_voice 生成",
          items: { type: ["string", "object"] },
        },
        assets: { type: "array", items: { type: "string" }, description: "本幕使用的素材 id 列表（记录用）" },
        tailMs: { type: "integer", minimum: 0, description: "旁白结束后的尾留（毫秒），默认 300" },
        beforeId: { type: "string", description: "新场景插入到该场景之前" },
        ids: { type: "array", items: { type: "string" }, description: "reorder 时的完整场景顺序" },
        deleteSource: { type: "boolean", description: "remove 时是否同时删除场景源文件，默认 true" },
        title: { type: "string" },
        durationMode: { type: "string", enum: ["extend", "fixed"] },
        fixedDurationMs: { type: ["integer", "null"], minimum: 250 },
        music: { type: ["object", "null"], description: "{ path, gainDb?, duckDb?, fadeInMs?, fadeOutMs? }" },
        sounds: { type: "array", items: { type: "object" }, description: "音效数组：{ id, path, sceneId?, atMs, gainDb?, fadeInMs?, fadeOutMs?, durationMs? }" },
        detail: DETAIL_WITH_SUMMARY_PROP,
      },
      required: ["project", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_assets",
    description:
      "项目素材库（assets/manifest.json）：宿主生成或下载的图片/视频/音频/字体用 import 复制进项目并登记稳定 id，多份新素材用 import_batch 一次原子入库（单次项目写保护；任一项失败时 manifest 与现有文件保持不变）；replace 保留原 id 与所有引用替换内容；list / inspect 返回素材清单、缺失文件、哈希不一致与未登记引用；remove 可选删除文件。默认 compact 保留验收所需清单与问题，完整诊断传 detail: \"full\"。flying-free 不生成素材、不保存模型参数或密钥。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        action: { type: "string", enum: ["list", "inspect", "import", "import_batch", "replace", "remove"] },
        id: { type: "string", description: "素材 id（replace / remove 必填；import 可指定稳定 id）" },
        sourcePath: { type: "string", description: "宿主侧已有文件的绝对路径，或项目内相对路径" },
        contentBase64: { type: "string", description: "直接传入二进制内容（base64）；与 sourcePath 二选一" },
        filename: { type: "string", description: "原始文件名（用于判断类型与扩展名）" },
        kind: { type: "string", enum: ["image", "video", "audio", "font", "other"] },
        tags: { type: "array", items: { type: "string" } },
        assets: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          description: "import_batch 的新素材数组；每项使用 sourcePath 或 contentBase64，不支持 replace",
          items: {
            type: "object",
            properties: {
              sourcePath: { type: "string" },
              contentBase64: { type: "string" },
              filename: { type: "string" },
              id: { type: "string" },
              kind: { type: "string", enum: ["image", "video", "audio", "font", "other"] },
              tags: { type: "array", items: { type: "string" } },
            },
            additionalProperties: false,
          },
        },
        deleteFile: { type: "boolean", description: "remove 时是否同时删除素材文件，默认 false" },
        detail: DETAIL_PROP,
      },
      required: ["project", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_versions",
    description:
      "整项目版本快照与页面恢复：create 手动留存，list 查看历史与当前版本，read 查看文件清单，restore 恢复整版（恢复前自动留存当前状态，失败回滚），pin/unpin 固定收藏，prune 清理不再引用的对象；restore_page 恢复上一次有效作品备份到 page.html（只保留最近一份通过自检或已导出过的作品备份，不恢复素材和场景源码；用户说「还是上一版好看」「改坏了，恢复一下」时用它，恢复后用 preview_sheet 重新自检）。快照覆盖源码、composition、场景、页面、素材、旁白、字幕、方案；不含 MP4 与 .ff 缓存。恢复以整项目为单位，不支持只恢复单场景。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        action: { type: "string", enum: ["list", "create", "read", "restore", "restore_page", "pin", "unpin", "prune"] },
        id: { type: "string", description: "版本 id（read / restore / pin / unpin）" },
        label: { type: "string", description: "版本说明（create）" },
        pinned: { type: "boolean" },
      },
      required: ["project", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_captions",
    description:
      "字幕体系（captions/captions.json）：list 查看字幕；upsert 新增/修改一条 cue 的文本与时间（手工改字不重跑 TTS）；remove 删除；generate 从旁白清单与统一时间轴按句自动切分（不伪造逐字时间戳）；import 导入 SRT/VTT；export 导出 SRT/VTT。export 始终返回完整字幕内容；默认 compact 保留全部 cue 文本与时间，完整文档字段传 detail: \"full\"。字幕通过 build_composition 进入画面 overlay 与导出时间轴。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        action: { type: "string", enum: ["list", "upsert", "remove", "generate", "import", "export"] },
        id: { type: "string" },
        text: { type: "string" },
        startMs: { type: "integer", minimum: 0 },
        endMs: { type: "integer", minimum: 1 },
        sceneId: { type: "string" },
        format: { type: "string", enum: ["srt", "vtt"] },
        content: { type: "string", description: "import 时的 SRT / VTT 全文" },
        mode: { type: "string", enum: ["replace", "merge"], description: "import / generate 时与已有字幕的合并方式" },
        maxChars: { type: "integer", minimum: 6, maximum: 120 },
        minDurationMs: { type: "integer", minimum: 100 },
        detail: DETAIL_WITH_SUMMARY_PROP,
      },
      required: ["project", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "build_composition",
    description:
      "把 composition.json + scenes/*.html + 旁白/配乐/音效/字幕按统一时间轴组装成可预览、可导出的 page.html。默认写入 page.html；时间轴存在冲突（缺旁白、固定片长溢出、字幕越界、超过 5 分钟等）时不覆盖现有页面并返回 conflicts。extend 模式旁白变长自动延长本幕并顺延后续场景，不压缩较短旁白；fixed 模式冲突明确报错、不缩放不截断。默认 compact 返回组装结果、场景数、冲突与警告；需要完整 timeline / scenes 时传 detail: \"full\"。**默认组装成功后自动按 standard 档自检**并返回 inspect（summary）与拼图 / 局部截图；只组装不自检传 inspect: false；也可传 inspect 对象自定义（如 { timesMs: [6500, 7600] } 或 { preset: \"quick\" }）。自动自检已覆盖整体、首尾与转场，直接使用结果，不再调用 preview_sheet 复检（除非有实际问题需要复检）。write: false 只校验时间轴、不写页面也不自检；组装失败时不执行自检。",
    inputSchema: {
      type: "object",
      properties: {
        project: PROJECT_PROP,
        write: { type: "boolean", description: "是否写入 page.html，默认 true；false 只校验并返回时间轴（不自检）" },
        inspect: {
          type: ["object", "boolean"],
          description:
            "组装成功后的自检：省略即默认 { preset: \"standard\" } 自动自检；false 跳过自检；对象与 preview_sheet 参数相同（preset / include / sampling / frames / timesMs / groups / canvas / output），自检结果写在返回的 inspect 字段并附带拼图图片。write: false 时不能传对象",
        },
        detail: DETAIL_PROP,
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
];

/* ───────── 服务端实现 ───────── */

const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_INTERNAL_ERROR = -32603;
const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const RPC_RESOURCE_NOT_FOUND = -32002;

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

const errorResponse = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

export const createMcpServer = (options: McpServerOptions = {}): McpServer => {
  const packageRoot = options.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const cwd = options.cwd ?? process.cwd();
  const serverVersion = readServerVersion(packageRoot);
  const commands: McpCommands = {
    doctor: options.commands?.doctor ?? doctorCommand,
    skills: options.commands?.skills ?? skillsCommand,
    skill: options.commands?.skill ?? skillCommand,
    init: options.commands?.init ?? initCommand,
    inspect: options.commands?.inspect ?? inspectCommand,
    render: options.commands?.render ?? renderCommand,
    voice: options.commands?.voice ?? voiceCommand,
  };
  let viewer: ViewerService | undefined = options.viewer;
  const ensureViewer = (): ViewerService => {
    if (!viewer) viewer = createViewerClient({ cwd });
    return viewer;
  };
  const previewUrlOf = (projectDir: string): string | undefined => viewer?.urlOf(projectDir);

  const guideIndex = async (): Promise<GuideIndex> => loadGuides(packageRoot);

  const sendProgress = (
    progressToken: unknown,
    progress: number,
    total: number | undefined,
    message: string,
  ): void => {
    if (progressToken === undefined || progressToken === null || options.notify === undefined) return;
    options.notify({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: {
        progressToken,
        progress,
        ...(total === undefined ? {} : { total }),
        message,
      },
    });
  };

  /** 记录带 project 参数的调用耗时 / 返回文本量到 `.ff/perf.json`（仅统计已有项目，失败不影响工具结果）。 */
  const recordPerfOf = async (
    baseCwd: string,
    tool: string,
    args: Record<string, unknown>,
    durationMs: number,
    textChars: number,
    images: number,
  ): Promise<void> => {
    const rawProject =
      typeof args.project === "string" && args.project.trim() !== "" ? args.project : undefined;
    const projectArg = rawProject;
    if (projectArg === undefined) return;
    const projectDir = resolve(baseCwd, projectArg);
    const info = await stat(projectDir).catch(() => undefined);
    if (!info?.isDirectory()) return;
    await withProjectWrite(projectDir, () =>
      recordToolPerf(projectDir, { tool, durationMs, textChars, images }),
    );
  };

  const toolError = (error: unknown): ToolResult => {    if (error instanceof McpToolError) {
      return {
        content: [
          {
            type: "text",
            text: jsonText({
              success: false,
              code: error.code,
              message: error.message,
              ...error.extra,
            }),
          },
        ],
        isError: true,
      };
    }
    if (error instanceof CliError) {
      return {
        content: [
          {
            type: "text",
            text: jsonText({
              success: false,
              code: error.code ?? "tool_error",
              message: error.message,
              ...(error.hint === undefined ? {} : { hint: error.hint }),
            }),
          },
        ],
        isError: true,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    const code =
      typeof (error as { code?: unknown } | null)?.code === "string"
        ? (error as { code: string }).code
        : "tool_error";
    return {
      content: [{ type: "text", text: jsonText({ success: false, code, message }) }],
      isError: true,
    };
  };

  const executePreviewSheetTool = async (
    args: Record<string, unknown>,
    progressToken: unknown,
  ): Promise<{ result: ToolResult; payload: Record<string, unknown> | InspectSummary; imageContents: ToolContent[] }> => {
        const project = requireString(args, "project");
        const detail = inspectDetailOf(args);
        const presetValue = optionalString(args, "preset");
        let preset: SheetPreset | undefined;
        if (presetValue !== undefined) {
          if (!isSheetPreset(presetValue)) {
            throw invalidArgs(`参数 preset 可选 ${SHEET_PRESETS.join(" / ")}`);
          }
          preset = presetValue;
        }
        let include: SheetIncludeOptions | undefined;
        const rawInclude = args.include;
        if (rawInclude !== undefined) {
          if (rawInclude === null || typeof rawInclude !== "object" || Array.isArray(rawInclude)) {
            throw invalidArgs("参数 include 需要是对象");
          }
          const item = rawInclude as Record<string, unknown>;
          const flags: SheetIncludeOptions = {};
          for (const key of ["overview", "firstLast", "transitions", "blankFrames", "detailCrops"] as const) {
            const value = item[key];
            if (value === undefined || value === null) continue;
            if (typeof value !== "boolean") throw invalidArgs(`参数 include.${key} 需要是布尔值`);
            flags[key] = value;
          }
          include = flags;
        }
        const frames = optionalPositiveInt(args, "frames");
        const timesMs = optionalIntegerArray(args, "timesMs");
        const samplingValue = optionalString(args, "sampling");
        const canvas = optionalString(args, "canvas");
        const entry = optionalString(args, "path");
        const output = optionalString(args, "output");
        const rawGroups = args.groups;
        let groups: InspectSheetGroupOptions[] | undefined;
        if (rawGroups !== undefined) {
          if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
            throw invalidArgs("groups 需要非空数组");
          }
          groups = rawGroups.map((raw, index) => {
            if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
              throw invalidArgs(`groups[${index}] 需要是对象`);
            }
            const item = raw as Record<string, unknown>;
            const name = optionalString(item, "name");
            const samplingItem = optionalString(item, "sampling");
            let groupSampling: SheetSampling | undefined;
            if (samplingItem !== undefined) {
              if (!isSheetSampling(samplingItem)) {
                throw invalidArgs(`groups[${index}].sampling 可选 ${SHEET_SAMPLINGS.join(" / ")}`);
              }
              groupSampling = samplingItem;
            }
            const groupFrames = optionalPositiveInt(item, "frames");
            const groupTimes = optionalIntegerArray(item, "timesMs");
            const groupOutput = optionalString(item, "output");
            return {
              ...(name === undefined ? {} : { name }),
              ...(groupSampling === undefined ? {} : { sampling: groupSampling }),
              ...(groupFrames === undefined ? {} : { frames: groupFrames }),
              ...(groupTimes === undefined ? {} : { timesMs: groupTimes }),
              ...(groupOutput === undefined ? {} : { output: groupOutput }),
            };
          });
        }
        let sampling: SheetSampling | undefined;
        if (samplingValue !== undefined) {
          if (!isSheetSampling(samplingValue)) {
            throw invalidArgs(`参数 sampling 可选 ${SHEET_SAMPLINGS.join(" / ")}`);
          }
          sampling = samplingValue;
        }
        // 默认路径：不指定预设 / 采样方式时直接按 standard 档完成整体验收。
        if (
          preset === undefined &&
          sampling === undefined &&
          frames === undefined &&
          timesMs === undefined &&
          groups === undefined
        ) {
          preset = "standard";
        }
        const projectDir = await resolveProjectDir(cwd, project);
        sendProgress(progressToken, 0, undefined, "正在截图自检…");
        const result = await commands.inspect({
          projectDir,
          ...(preset === undefined ? {} : { preset }),
          ...(include === undefined ? {} : { include }),
          ...(groups === undefined ? {} : { groups }),
          ...(sampling === undefined ? {} : { sampling }),
          ...(frames === undefined ? {} : { frames }),
          ...(timesMs === undefined ? {} : { timesMs }),
          ...(canvas === undefined ? {} : { canvas }),
          ...(entry === undefined ? {} : { entry }),
          ...(output === undefined ? {} : { output }),
        });
        const hasOverall =
          timesMs === undefined &&
          (groups === undefined || groups.some((group) => group.timesMs === undefined)) &&
          include?.overview !== false;
        if (hasOverall) {
          // 完整报告留在工程目录，供需要时再读；Agent 日常只看 summary / compact
          await atomicWriteJson(join(projectDir, QUALITY_REPORT_FILE), {
            version: 1,
            checkedAt: Date.now(),
            ...result,
          }).catch(() => undefined);
          await recordQualityCheck(projectDir, result.entry, {
            pageErrors: result.pageErrors,
            blockedRequests: result.blockedRequests,
            warnings: result.warnings,
            width: result.width,
            height: result.height,
            durationMs: result.durationMs,
            frames: result.frames,
            audit: result.audit,
          });
        }
        const previewUrl = previewUrlOf(projectDir);
        const renderedGroups = result.groups ?? [];
        const imagePaths =
          renderedGroups.length > 0 ? renderedGroups.map((group) => group.outputPath) : [result.outputPath];
        const images = await Promise.all(imagePaths.map((imagePath) => readFile(imagePath)));
        const withImage = (bytes: number) => ({ mimeType: "image/jpeg", bytes });
        const describedGroups = renderedGroups.map((group, index) => ({
          ...group,
          image: withImage(images[index]?.length ?? group.bytes),
        }));
        // 问题处的原分辨率局部截图：CLI 已写成项目里的文件，这里读回来作为独立 image 内容返回。
        // 此前 compact 模式只回传描述，模型看不到高清细节，等于没解决"还要自己截图"。
        const crops = result.detailCrops ?? [];
        const cropImages = await Promise.all(
          crops.map(async (crop) => {
            try {
              return await readFile(crop.outputPath);
            } catch {
              return undefined;
            }
          }),
        );
        // 只有真的读到了图片才继续保留 cropIndex：否则编号会指向一张没有返回的图
        const readableCrops = crops.filter((_, index) => cropImages[index] !== undefined);
        const readableCropIndexes = new Set(readableCrops.map((crop) => crop.cropIndex));
        const describedCrops = readableCrops.map((crop) => ({
          timeMs: crop.timeMs,
          selector: crop.selector,
          ...(crop.sceneId === undefined ? {} : { sceneId: crop.sceneId }),
          clip: crop.clip,
          bytes: crop.bytes,
          cropIndex: crop.cropIndex,
          output: crop.output,
          outputPath: crop.outputPath,
        }));
        const reportedIssues = result.issues?.map((issue) => {
          if (issue.cropIndex === undefined || readableCropIndexes.has(issue.cropIndex)) return issue;
          const { cropIndex: _dropped, ...rest } = issue;
          return rest;
        });
        const payload =
          detail === "full"
            ? {
                ...result,
                ...(reportedIssues === undefined ? {} : { issues: reportedIssues }),
                ...(renderedGroups.length > 0 ? { groups: describedGroups } : {}),
                image: withImage(images[0]?.length ?? result.bytes),
                ...(previewUrl === undefined ? {} : { previewUrl }),
              }
            : detail === "compact"
              ? {
                success: result.success,
                project: result.project,
                dir: result.dir,
                entry: result.entry,
                output: result.output,
                outputPath: result.outputPath,
                ...(result.cover === undefined ? {} : { cover: result.cover }),
                width: result.width,
                height: result.height,
                frames: result.frames,
                timesMs: result.timesMs,
                durationMs: result.durationMs,
                durationSource: result.durationSource,
                sampling: result.sampling,
                coverage: result.coverage,
                layoutIssues: result.layoutIssues,
                ...(result.preset === undefined ? {} : { preset: result.preset }),
                ...(result.include === undefined ? {} : { include: result.include }),
                ...(result.presetNotes === undefined ? {} : { presetNotes: result.presetNotes }),
                ...(reportedIssues === undefined ? {} : { issues: reportedIssues }),
                ...(describedCrops.length === 0 ? {} : { detailCrops: describedCrops }),
                audioTracks: result.audioTracks,
                missingAudio: result.missingAudio,
                blockedRequests: result.blockedRequests,
                pageErrors: result.pageErrors,
                quality: result.quality,
                audit: result.audit,
                bytes: result.bytes,
                warnings: result.warnings,
                elapsedMs: result.elapsedMs,
                ...(result.timings === undefined ? {} : { timings: result.timings }),
                ...(renderedGroups.length > 0 ? { groups: describedGroups } : {}),
                image: withImage(images[0]?.length ?? result.bytes),
                ...(previewUrl === undefined ? {} : { previewUrl }),
              }
              : summarizeInspect(result, {
                  ...(reportedIssues === undefined ? {} : { reportedIssues }),
                });
        const cropNote =
          describedCrops.length > 0
            ? `\n另有 ${describedCrops.length} 张问题处原分辨率局部截图，接在拼图之后；issues 里带 cropIndex 的问题对应第 cropIndex+1 张局部图。`
            : "";
        const instruction =
          (images.length > 1
            ? `\n共 ${images.length} 张拼图，按输出顺序在本结果的 image 内容里；请逐张查看本次全部返回图片，按 quality-check 只集中修复 P0 / P1 实际影响交付的问题；已有有效结果不重复截图。`
            : "\n拼图图片在本结果的 image 内容里；请直接查看图片，按 quality-check 只集中修复 P0 / P1 实际影响交付的问题；已有有效结果不重复截图。") +
          cropNote;
        const imageContents: ToolContent[] = [
          ...images.map(
            (image): ToolContent => ({ type: "image", data: image.toString("base64"), mimeType: "image/jpeg" }),
          ),
          ...cropImages
            .filter((image) => image !== undefined)
            .map(
              (image): ToolContent => ({
                type: "image",
                data: (image as Buffer).toString("base64"),
                mimeType: "image/jpeg",
              }),
            ),
        ];
        const toolResult: ToolResult = {
          content: [
            {
              type: "text",
              text: `${jsonText(payload)}${instruction}`,
            },
            ...imageContents,
          ],
        };
        return { result: toolResult, payload, imageContents };
  };

  const runTool = async (name: string, args: Record<string, unknown>, progressToken: unknown): Promise<ToolResult> => {
    switch (name) {
      case "manage_scenes": {
        const projectDir = await resolveProjectDir(cwd, requireString(args, "project"));
        const action = requireString(args, "action");
        const detail = detailOf(args);
        if (action === "list") {
          const composition = await readComposition(projectDir);
          if (!composition) {
            return { content: [{ type: "text", text: jsonText({ success: true, exists: false, composition: null, scenes: [] }) }] };
          }
          const timeline = await buildTimeline(projectDir, composition);
          return {
            content: [{ type: "text", text: jsonText({ success: true, exists: true, composition, scenes: composition.scenes, timeline }) }],
          };
        }
        if (action === "read") {
          const id = requireString(args, "id");
          const composition = await readComposition(projectDir);
          const scene = composition ? sceneById(composition, id) : undefined;
          if (!scene) throw new McpToolError("scene_not_found", `场景不存在：${id}`);
          const html = await readSceneSource(projectDir, scene);
          return { content: [{ type: "text", text: jsonText({ success: true, scene, html }) }] };
        }
        if (action === "configure") {
          const composition = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "修改组合配置前自动留存");
            const current = await ensureComposition(projectDir);
            const next: Record<string, unknown> = { ...current };
            if (args.title !== undefined) {
              if (typeof args.title !== "string") throw invalidArgs("title 需要是字符串");
              if (args.title.trim()) next.title = args.title.trim();
              else delete next.title;
            }
            if (args.durationMode !== undefined) next.durationMode = args.durationMode;
            if (args.fixedDurationMs === null) delete next.fixedDurationMs;
            else if (typeof args.fixedDurationMs === "number") next.fixedDurationMs = args.fixedDurationMs;
            if (args.music === null) delete next.music;
            else if (args.music !== undefined) next.music = args.music;
            if (args.sounds !== undefined) next.sounds = args.sounds;
            return writeComposition(projectDir, next as unknown as Composition);
          });
          const timeline = await buildTimeline(projectDir, composition);
          if (detail === "summary") {
            return {
              content: [
                {
                  type: "text",
                  text: jsonText({
                    success: true,
                    action,
                    durationMs: timeline.durationMs,
                    sceneCount: composition.scenes.length,
                    conflicts: timeline.conflicts,
                  }),
                },
              ],
            };
          }
          return {
            content: [{ type: "text", text: jsonText({ success: true, composition, timeline, conflicts: timeline.conflicts }) }],
          };
        }
        const id = optionalString(args, "id");
        const html = optionalString(args, "html");
        const narration = Array.isArray(args.narration)
          ? (args.narration as Array<string | { id: string; atMs?: number; gapAfterMs?: number }>)
          : undefined;
        const assets = Array.isArray(args.assets)
          ? args.assets.filter((item): item is string => typeof item === "string")
          : undefined;
        const durationMs = typeof args.durationMs === "number" ? args.durationMs : undefined;
        const tailMs = typeof args.tailMs === "number" ? args.tailMs : undefined;
        const name = optionalString(args, "name");
        let result: unknown;
        if (action === "upsert") {
          if (!id) throw invalidArgs("upsert 需要 id");
          result = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `更新场景 ${id} 前自动留存`);
            return upsertScene(projectDir, {
              id,
              ...(name === undefined ? {} : { name }),
              ...(html === undefined ? {} : { html }),
              ...(durationMs === undefined ? {} : { durationMs }),
              ...(narration === undefined ? {} : { narration }),
              ...(assets === undefined ? {} : { assets }),
              ...(tailMs === undefined ? {} : { tailMs }),
              ...(optionalString(args, "beforeId") === undefined ? {} : { beforeId: optionalString(args, "beforeId") as string }),
            });
          });
        } else if (action === "update") {
          if (!id) throw invalidArgs("update 需要 id");
          result = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `更新场景 ${id} 前自动留存`);
            return updateScene(projectDir, id, {
              ...(name === undefined ? {} : { name }),
              ...(durationMs === undefined ? {} : { durationMs }),
              ...(narration === undefined ? {} : { narration }),
              ...(assets === undefined ? {} : { assets }),
              ...(tailMs === undefined ? {} : { tailMs }),
            });
          });
        } else if (action === "write_source") {
          if (!id) throw invalidArgs("write_source 需要 id");
          if (html === undefined) throw invalidArgs("write_source 需要 html");
          result = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `修改场景 ${id} 源码前自动留存`);
            return writeSceneSource(projectDir, id, html);
          });
        } else if (action === "reorder") {
          if (!Array.isArray(args.ids) || args.ids.some((item) => typeof item !== "string")) {
            throw invalidArgs("reorder 需要 ids 字符串数组");
          }
          result = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "调整场景顺序前自动留存");
            return reorderScenes(projectDir, args.ids as string[]);
          });
        } else if (action === "remove") {
          if (!id) throw invalidArgs("remove 需要 id");
          result = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `删除场景 ${id} 前自动留存`);
            return removeScene(projectDir, id, { deleteSource: args.deleteSource !== false });
          });
        } else {
          throw invalidArgs("action 可选 list / read / upsert / update / write_source / reorder / remove / configure");
        }
        const composition = await readComposition(projectDir);
        const timeline = composition ? await buildTimeline(projectDir, composition) : undefined;
        if (detail === "summary") {
          const removed =
            action === "remove" && result !== null && typeof result === "object" && "deletedSource" in result
              ? { deletedSource: (result as { deletedSource?: boolean }).deletedSource === true }
              : {};
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  action,
                  ...(id === undefined ? {} : { sceneId: id }),
                  ...(action === "reorder" ? { order: composition?.scenes.map((scene) => scene.id) ?? [] } : {}),
                  ...removed,
                  durationMs: timeline?.durationMs ?? 0,
                  sceneCount: composition?.scenes.length ?? 0,
                  conflicts: timeline?.conflicts ?? [],
                }),
              },
            ],
          };
        }
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                result,
                composition,
                ...(timeline === undefined ? {} : { timeline, conflicts: timeline.conflicts }),
              }),
            },
          ],
        };
      }

      case "manage_assets": {
        const projectDir = await resolveProjectDir(cwd, requireString(args, "project"));
        const action = requireString(args, "action");
        const detail = detailOf(args);
        if (action === "list") {
          const manifest = await readAssetManifest(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText(
                  detail === "full"
                    ? { success: true, manifest: "assets/manifest.json", assets: manifest.assets }
                    : {
                        success: true,
                        manifest: "assets/manifest.json",
                        counts: countAssets(manifest.assets),
                        assets: manifest.assets.map(compactAsset),
                      },
                ),
              },
            ],
          };
        }
        if (action === "inspect") {
          const library = await inspectAssetLibrary(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText(
                  detail === "full"
                    ? { success: true, ...library }
                    : { success: true, ...library, assets: library.assets.map(compactAsset) },
                ),
              },
            ],
          };
        }
        if (action === "import_batch") {
          if (!Array.isArray(args.assets) || args.assets.length === 0) {
            throw invalidArgs("import_batch 需要非空 assets 数组");
          }
          const inputs: ImportAssetInput[] = args.assets.map((raw, index) => {
            if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
              throw invalidArgs(`assets[${index}] 需要是对象`);
            }
            const item = raw as Record<string, unknown>;
            const label = `assets[${index}]`;
            const itemSourcePath = optionalString(item, "sourcePath");
            const itemBase64 = optionalString(item, "contentBase64");
            if ((itemSourcePath === undefined) === (itemBase64 === undefined)) {
              throw invalidArgs(`${label} 需要 sourcePath 或 contentBase64（二选一）`);
            }
            let content: Buffer | undefined;
            if (itemBase64 !== undefined) {
              content = Buffer.from(itemBase64, "base64");
              if (content.byteLength === 0) throw invalidArgs(`${label} contentBase64 解码后为空`);
            }
            const itemFilename = optionalString(item, "filename");
            const itemId = optionalString(item, "id");
            const itemKind = optionalString(item, "kind");
            const itemTags = Array.isArray(item.tags)
              ? item.tags.filter((tag): tag is string => typeof tag === "string")
              : undefined;
            return {
              ...(content === undefined ? {} : { content }),
              ...(itemSourcePath === undefined ? {} : { sourcePath: itemSourcePath }),
              ...(itemFilename === undefined ? {} : { filename: itemFilename }),
              ...(itemId === undefined ? {} : { id: itemId }),
              ...(itemKind === undefined ? {} : { kind: itemKind as never }),
              ...(itemTags === undefined ? {} : { tags: itemTags }),
            };
          });
          const records = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "批量导入素材前自动留存");
            return importAssets(projectDir, inputs);
          });
          const library = await inspectAssetLibrary(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  imported: records.length,
                  assets: detail === "full" ? records : records.map(compactAsset),
                  counts: library.counts,
                  issues: library.issues,
                }),
              },
            ],
          };
        }
        const contentBase64 = optionalString(args, "contentBase64");
        let content: Buffer | undefined;
        if (contentBase64 !== undefined) {
          content = Buffer.from(contentBase64, "base64");
          if (content.byteLength === 0) throw invalidArgs("contentBase64 解码后为空");
        }
        const sourcePath = optionalString(args, "sourcePath");
        const filename = optionalString(args, "filename");
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((item): item is string => typeof item === "string")
          : undefined;
        if (action === "import") {
          if (content === undefined && sourcePath === undefined) throw invalidArgs("import 需要 sourcePath 或 contentBase64");
          const kind = optionalString(args, "kind");
          const record = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "导入素材前自动留存");
            return importAsset(projectDir, {
              ...(content === undefined ? {} : { content }),
              ...(sourcePath === undefined ? {} : { sourcePath }),
              ...(filename === undefined ? {} : { filename }),
              ...(optionalString(args, "id") === undefined ? {} : { id: optionalString(args, "id") as string }),
              ...(kind === undefined ? {} : { kind: kind as never }),
              ...(tags === undefined ? {} : { tags }),
            });
          });
          const library = await inspectAssetLibrary(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  asset: detail === "full" ? record : compactAsset(record),
                  issues: library.issues,
                }),
              },
            ],
          };
        }
        if (action === "replace") {
          const id = requireString(args, "id");
          if (content === undefined && sourcePath === undefined) throw invalidArgs("replace 需要 sourcePath 或 contentBase64");
          const record = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `替换素材 ${id} 前自动留存`);
            return replaceAsset(projectDir, id, {
              ...(content === undefined ? {} : { content }),
              ...(sourcePath === undefined ? {} : { sourcePath }),
              ...(filename === undefined ? {} : { filename }),
              ...(tags === undefined ? {} : { tags }),
            });
          });
          const library = await inspectAssetLibrary(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  asset: detail === "full" ? record : compactAsset(record),
                  issues: library.issues,
                }),
              },
            ],
          };
        }
        if (action === "remove") {
          const id = requireString(args, "id");
          const removed = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, `删除素材 ${id} 前自动留存`);
            return removeAsset(projectDir, id);
          });
          return {
            content: [
              {
                type: "text",
                text: jsonText(
                  detail === "full"
                    ? { success: true, ...removed }
                    : { success: true, removed: compactAsset(removed.removed), removedFile: removed.removedFile },
                ),
              },
            ],
          };
        }
        throw invalidArgs("action 可选 list / inspect / import / import_batch / replace / remove");
      }

      case "manage_versions": {
        const projectDir = await resolveProjectDir(cwd, requireString(args, "project"));
        const action = requireString(args, "action");
        if (action === "restore_page") {
          const restored = await restorePageBackup(projectDir);
          if (!restored) {
            return toolError(
              new McpToolError("no_backup", "这个项目还没有上一次有效作品备份", {
                extra: { hint: "只有通过自检或已导出的 page.html 在下次被覆盖前才会自动备份；先在对话里向用户确认要恢复的效果。" },
              }),
            );
          }
          const previewUrl = previewUrlOf(projectDir);
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  project: basename(projectDir),
                  file: PAGE_FILE,
                  path: join(projectDir, PAGE_FILE),
                  restored: true,
                  bytes: restored.content.byteLength,
                  previousPreserved: restored.previousPreserved,
                  ...(previewUrl === undefined ? {} : { previewUrl }),
                }),
              },
            ],
          };
        }
        if (action === "list") {
          const versions = await listVersions(projectDir);
          return { content: [{ type: "text", text: jsonText({ success: true, versions }) }] };
        }
        if (action === "create") {
          const label = optionalString(args, "label");
          const version = await withProjectWrite(projectDir, async () =>
            createVersion(projectDir, {
              ...(label === undefined ? {} : { label }),
              ...(typeof args.pinned === "boolean" ? { pinned: args.pinned } : {}),
            }),
          );
          return { content: [{ type: "text", text: jsonText({ success: true, version }) }] };
        }
        const id = optionalString(args, "id");
        if (action === "read") {
          const version = id ? await readVersion(projectDir, id) : null;
          if (!version) throw new McpToolError("version_not_found", `版本不存在：${id ?? "(缺少 id)"}`);
          return { content: [{ type: "text", text: jsonText({ success: true, version }) }] };
        }
        if (action === "restore") {
          if (!id) throw invalidArgs("restore 需要 id");
          const restored = await withProjectWrite(projectDir, async () => restoreVersion(projectDir, id));
          return { content: [{ type: "text", text: jsonText({ success: true, ...restored }) }] };
        }
        if (action === "pin" || action === "unpin") {
          if (!id) throw invalidArgs(`${action} 需要 id`);
          const version = await withProjectWrite(projectDir, async () => setVersionPinned(projectDir, id, action === "pin"));
          return { content: [{ type: "text", text: jsonText({ success: true, version }) }] };
        }
        if (action === "prune") {
          const removed = await withProjectWrite(projectDir, async () => pruneVersionObjects(projectDir));
          return { content: [{ type: "text", text: jsonText({ success: true, removedObjects: removed }) }] };
        }
        throw invalidArgs("action 可选 list / create / read / restore / restore_page / pin / unpin / prune");
      }

      case "manage_captions": {
        const projectDir = await resolveProjectDir(cwd, requireString(args, "project"));
        const action = requireString(args, "action");
        const detail = detailOf(args);
        const captionDocument = (document: CaptionsDocument): Record<string, unknown> =>
          detail === "full" ? { success: true, ...document } : { success: true, cues: document.cues };
        if (action === "list") {
          const document = await listCaptions(projectDir);
          if (detail === "summary") {
            return { content: [{ type: "text", text: jsonText({ success: true, action, count: document.cues.length }) }] };
          }
          return { content: [{ type: "text", text: jsonText(captionDocument(document)) }] };
        }
        if (action === "export") {
          const format = optionalString(args, "format") === "vtt" ? "vtt" : "srt";
          const content = await exportCaptions(projectDir, format);
          return { content: [{ type: "text", text: jsonText({ success: true, format, content }) }] };
        }
        if (action === "generate") {
          const maxChars = typeof args.maxChars === "number" ? args.maxChars : undefined;
          const minDurationMs = typeof args.minDurationMs === "number" ? args.minDurationMs : undefined;
          const document = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "生成字目前自动留存");
            return generateCaptionsFromNarration(projectDir, {
              ...(maxChars === undefined ? {} : { maxChars }),
              ...(minDurationMs === undefined ? {} : { minDurationMs }),
              ...(args.mode === "merge" ? { replace: false } : {}),
            });
          });
          if (detail === "summary") {
            return { content: [{ type: "text", text: jsonText({ success: true, action, count: document.cues.length }) }] };
          }
          return { content: [{ type: "text", text: jsonText(captionDocument(document)) }] };
        }
        if (action === "import") {
          const format = optionalString(args, "format") === "vtt" ? "vtt" : "srt";
          const content = requireString(args, "content");
          const document = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "导入字幕前自动留存");
            return importCaptions(projectDir, format, content, {
              ...(args.mode === "merge" ? { mode: "merge" as const } : {}),
            });
          });
          if (detail === "summary") {
            return { content: [{ type: "text", text: jsonText({ success: true, action, count: document.cues.length }) }] };
          }
          return { content: [{ type: "text", text: jsonText(captionDocument(document)) }] };
        }
        if (action === "upsert") {
          const text = requireString(args, "text");
          if (typeof args.startMs !== "number" || typeof args.endMs !== "number") {
            throw invalidArgs("upsert 需要 startMs 与 endMs");
          }
          const id = optionalString(args, "id");
          const sceneId = optionalString(args, "sceneId");
          const { document, cue } = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "修改字幕前自动留存");
            return upsertCaption(projectDir, {
              ...(id === undefined ? {} : { id }),
              text,
              startMs: args.startMs as number,
              endMs: args.endMs as number,
              ...(sceneId === undefined ? {} : { sceneId }),
            });
          });
          if (detail === "summary") {
            return {
              content: [
                {
                  type: "text",
                  text: jsonText({
                    success: true,
                    action,
                    cue,
                    count: document.cues.length,
                  }),
                },
              ],
            };
          }
          return { content: [{ type: "text", text: jsonText(captionDocument(document)) }] };
        }
        if (action === "remove") {
          const id = requireString(args, "id");
          const document = await withProjectWrite(projectDir, async () => {
            await protectProjectBeforeChange(projectDir, "删除字幕前自动留存");
            return removeCaption(projectDir, id);
          });
          if (detail === "summary") {
            return {
              content: [
                {
                  type: "text",
                  text: jsonText({ success: true, action, removedId: id, count: document.cues.length }),
                },
              ],
            };
          }
          return { content: [{ type: "text", text: jsonText(captionDocument(document)) }] };
        }
        throw invalidArgs("action 可选 list / upsert / remove / generate / import / export");
      }

      case "build_composition": {
        const projectName = requireString(args, "project");
        const projectDir = await resolveProjectDir(cwd, projectName);
        const write = args.write !== false;
        const detail = detailOf(args);
        let inspectArgs: Record<string, unknown> | undefined;
        if (args.inspect === false) {
          inspectArgs = undefined;
        } else if (write === false) {
          if (args.inspect !== undefined) {
            throw invalidArgs("write: false 只校验时间轴、不写 page.html，不能同时传 inspect；先 write: true 组装后再自检");
          }
        } else if (args.inspect === undefined) {
          // 默认路径：组装成功后直接按 standard 自检，不再额外调用 preview_sheet。
          inspectArgs = { project: projectName, preset: "standard", detail: "summary" };
        } else {
          if (typeof args.inspect !== "object" || args.inspect === null || Array.isArray(args.inspect)) {
            throw invalidArgs("inspect 需要是对象，或 false 跳过组装后的自检");
          }
          const previewTool = TOOLS.find((tool) => tool.name === "preview_sheet");
          inspectArgs = { ...(args.inspect as Record<string, unknown>), project: projectName, detail: "summary" };
          const validation = previewTool ? validateArguments(inspectArgs, previewTool.inputSchema) : null;
          if (validation) throw new McpToolError("INVALID_ARGS", validation);
        }
        const result = await assembleCompositionSafely(projectDir, { write });
        const payload: Record<string, unknown> =
          detail === "full"
            ? { success: result.ok, ...result }
            : {
                success: result.ok,
                ok: result.ok,
                page: result.page,
                ...(result.title === undefined ? {} : { title: result.title }),
                durationMs: result.durationMs,
                sceneCount: result.scenes.length,
                conflicts: result.conflicts,
                warnings: result.warnings,
                ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
              };
        if (!result.ok || inspectArgs === undefined) {
          return {
            content: [{ type: "text", text: jsonText(payload) }],
            ...(result.ok ? {} : { isError: true }),
          };
        }
        // 组装成功后顺带自检：直接复用结构化结果，不再从工具文本里二次解析 JSON
        const inspected = await executePreviewSheetTool(inspectArgs, progressToken);
        if (inspected.result.isError === true) return inspected.result;
        return {
          content: [
            {
              type: "text",
              text: `${jsonText({ ...payload, inspect: inspected.payload })}\n组装已完成并已运行自检；拼图与局部截图接在本结果之后，请直接查看图片再决定是否交付。`,
            },
            ...inspected.imageContents,
          ],
        };
      }

      case "read_skill": {
        const skillName = optionalString(args, "name")?.trim();
        const detail = detailOf(args);
        if (skillName === undefined || skillName === "") {
          const result: SkillsResult = await commands.skills(packageRoot);
          return { content: [{ type: "text", text: jsonText(result) }] };
        }
        const skill: SkillResult = await commands.skill(packageRoot, skillName);
        if (detail === "full") return { content: [{ type: "text", text: skill.source }] };
        const digest = SKILL_DIGESTS[skill.id];
        if (digest === undefined) {
          return { content: [{ type: "text", text: skill.source }] };
        }
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                id: skill.id,
                title: skill.title,
                summary: digest.summary,
                keyPoints: digest.keyPoints,
                uri: `flying-free://skills/${skill.id}`,
                next: '需要完整原文或边界规则时传 detail: "full"，或读取 uri 对应的 MCP Resource。',
              }),
            },
          ],
        };
      }

      case "manage_project": {
        const target = requireString(args, "project");
        const canvas = optionalString(args, "canvas");
        const title = optionalString(args, "title");
        const initialized = await commands.init({
          cwd,
          target,
          packageRoot,
          ...(canvas === undefined ? {} : { canvas }),
          ...(title === undefined ? {} : { title }),
        });
        // 新建项目只传 project / canvas / title 时相当于建项目（brief 保持为空）；
        // 带任何方案字段，或项目已有 brief 时更新 title / canvas，则一并保存已确认方案。
        const metaKeys = new Set(["project", "canvas", "title"]);
        const projectDir = await resolveProjectDir(cwd, target);
        const existingBrief = await readBrief(projectDir);
        const nonProjectKeys = Object.keys(args).filter((key) => key !== "project");
        const hasBriefOnlyInput = nonProjectKeys.some((key) => !metaKeys.has(key));
        const shouldSaveBrief = hasBriefOnlyInput || (existingBrief !== null && nonProjectKeys.length > 0);
        if (!shouldSaveBrief) {
          return { content: [{ type: "text", text: jsonText(initialized) }] };
        }
        const projectId = basename(projectDir);
        const saved = await saveBrief(projectDir, projectId, args, { previewUrl: previewUrlOf(projectDir) });
        return {
          content: [{ type: "text", text: jsonText({ ...initialized, ...saved.state }) }],
        };
      }

      case "get_project": {
        const project = optionalString(args, "project");
        if (project === undefined || project.trim() === "") {
          if (args.detail !== undefined) throw invalidArgs("detail 需要与 project 一起使用");
          const projects = await listMcpProjects(cwd);
          return { content: [{ type: "text", text: jsonText({ success: true, count: projects.length, projects }) }] };
        }
        const projectDir = await resolveProjectDir(cwd, project);
        const projectId = basename(projectDir);
        if (args.detail === "resume") {
          const [resume, perf] = await Promise.all([
            getProjectResume(projectDir, projectId, { previewUrl: previewUrlOf(projectDir) }),
            readToolPerf(projectDir),
          ]);
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  ...resume,
                  perf: {
                    calls: perf.calls,
                    wallMs: perf.wallMs,
                    toolMs: perf.toolMs,
                    thinkMs: perf.thinkMs,
                    textChars: perf.textChars,
                    images: perf.images,
                  },
                }),
              },
            ],
          };
        }
        if (args.detail === "perf") {
          const perf = await readToolPerf(projectDir);
          return {
            content: [
              { type: "text", text: jsonText({ success: true, project: projectId, file: PERF_FILE, ...perf }) },
            ],
          };
        }
        const [payload, composition, versions, assetLibrary, fingerprint] = await Promise.all([
          getProjectState(projectDir, projectId, { previewUrl: previewUrlOf(projectDir) }),
          readComposition(projectDir),
          listVersions(projectDir),
          inspectAssetLibrary(projectDir),
          calculateProjectFingerprint(projectDir),
        ]);
        const timeline = composition ? await buildTimeline(projectDir, composition) : null;
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                ...payload,
                fingerprint: fingerprint.fingerprint,
                composition:
                  composition === null
                    ? null
                    : {
                        title: composition.title,
                        durationMode: composition.durationMode,
                        fixedDurationMs: composition.fixedDurationMs,
                        sceneCount: composition.scenes.length,
                        music: composition.music,
                        soundCount: composition.sounds.length,
                      },
                timeline:
                  timeline === null
                    ? null
                    : {
                        durationMs: timeline.durationMs,
                        durationMode: timeline.durationMode,
                        scenes: timeline.scenes.map((scene) => ({
                          id: scene.id,
                          name: scene.name,
                          startMs: scene.startMs,
                          endMs: scene.endMs,
                          localDurationMs: scene.localDurationMs,
                          narrationCount: scene.narration.length,
                        })),
                        captionCount: timeline.captions.length,
                        conflicts: timeline.conflicts,
                      },
                assets: { counts: assetLibrary.counts, issues: assetLibrary.issues },
                versions: versions.slice(0, 8),
              }),
            },
          ],
        };
      }

      case "confirm_visual_review": {
        const project = requireString(args, "project");
        const projectDir = await resolveProjectDir(cwd, project);
        const note = optionalString(args, "note");
        const visualReview = await recordVisualReview(projectDir, note);
        return {
          content: [
            {
              type: "text",
              text: jsonText({ success: true, project: basename(projectDir), visualReview }),
            },
          ],
        };
      }

      case "open_viewer": {
        const project = requireString(args, "project");
        const projectDir = await resolveProjectDir(cwd, project);
        const projectId = basename(projectDir);
        // 旧项目 / 直接导出的成片可能没有封面：打开时按成片抽一帧补 cover.jpg（已存在则跳过）
        const existingVideo = await findVideoFile(projectDir);
        if (existingVideo !== null) await ensureVideoCover(projectDir, existingVideo).catch(() => false);
        const opened = await ensureViewer().open(projectDir, projectId);
        const payload = await getProjectState(projectDir, projectId, { previewUrl: opened.url });
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                projectId,
                ...(opened.viewerProjectId === undefined ? {} : { viewerProjectId: opened.viewerProjectId }),
                url: opened.url,
                port: opened.port,
                reused: opened.reused,
                ...payload,
              }),
            },
          ],
        };
      }

      case "save_drafts": {
        const project = requireString(args, "project");
        const projectDir = await resolveProjectDir(cwd, project);
        const projectId = basename(projectDir);
        const result = await saveDrafts(projectDir, projectId, args, { previewUrl: previewUrlOf(projectDir) });
        return {
          content: [{ type: "text", text: jsonText({ success: true, files: result.files, ...result.state }) }],
        };
      }

      case "check_environment": {
        const report: DoctorReport = await commands.doctor({ packageRoot });
        return { content: [{ type: "text", text: jsonText(report) }] };
      }

      case "read_page": {
        const project = requireString(args, "project");
        const relativePath = optionalString(args, "path") ?? "page.html";
        const projectDir = await resolveProjectDir(cwd, project);
        const target = await projectReadFile(projectDir, relativePath);
        let content: string;
        try {
          content = await readFile(target, "utf8");
        } catch {
          throw new CliError(`文件不存在：${relativePath}`, {
            code: "no_page",
            hint: "先调用 update_page 写 page.html，或检查 path。",
          });
        }
        return { content: [{ type: "text", text: content }] };
      }

      case "update_page": {
        const project = requireString(args, "project");
        const relativePath = optionalString(args, "path") ?? "page.html";
        const hasContent = args.content !== undefined;
        const hasEdit = args.old_text !== undefined || args.new_text !== undefined;
        if (hasContent && hasEdit) {
          throw invalidArgs("content 整页写入与 old_text/new_text 精确替换二选一，不能同时传入");
        }
        if (!hasContent && !hasEdit) {
          throw invalidArgs("需要传 content（整页写入）或 old_text + new_text（精确替换）");
        }
        const projectDir = await resolveProjectDir(cwd, project);
        const target = await projectFile(projectDir, relativePath);
        const isPage = normalizeProjectPath(relativePath) === PAGE_FILE;
        if (hasContent) {
          const content = args.content;
          if (typeof content !== "string") throw invalidArgs("参数 content 需要是字符串（完整页面源码）");
          const existed = await withProjectWrite(projectDir, async () => {
            const alreadyExists = existsSync(target);
            if (alreadyExists) await protectProjectBeforeChange(projectDir, `覆盖 ${relativePath} 前自动留存`);
            if (isPage) await backupValidPageBeforeChange(projectDir, content);
            await mkdir(dirname(target), { recursive: true });
            await atomicWriteFile(target, content);
            return alreadyExists;
          });
          const previewUrl = previewUrlOf(projectDir);
          const bytes = Buffer.byteLength(content, "utf8");
          const lines = content === "" ? 0 : content.split(/\r?\n/).length;
          return {
            content: [
              {
                type: "text",
                text: jsonText({
                  success: true,
                  mode: "write",
                  project: basename(projectDir),
                  file: relativePath,
                  path: target,
                  bytes,
                  lines,
                  created: !existed,
                  ...(previewUrl === undefined ? {} : { previewUrl }),
                }),
              },
            ],
          };
        }
        const oldText = args.old_text;
        const newText = args.new_text;
        if (typeof oldText !== "string" || oldText === "") throw invalidArgs("参数 old_text 需要是非空字符串");
        if (typeof newText !== "string") throw invalidArgs("参数 new_text 需要是字符串（可为空串表示删除）");
        if (oldText === newText) throw invalidArgs("old_text 与 new_text 相同，没有可修改的内容");
        const replaceAll = optionalBoolean(args, "replace_all") ?? false;
        const { occurrences, updated } = await withProjectWrite(projectDir, async () => {
          let current: string;
          try {
            current = await readFile(target, "utf8");
          } catch {
            throw new CliError(`文件不存在：${relativePath}`, {
              code: "no_page",
              hint: "先调用 update_page 写 page.html，或检查 path。",
            });
          }
          const count = current.split(oldText).length - 1;
          if (count === 0) {
            throw new CliError(`在 ${relativePath} 里没有找到 old_text 片段`, {
              code: "not_found",
              hint: "先调用 read_page 读取当前页面，把 old_text 改成文件里的原文（含空白与缩进）。",
            });
          }
          if (count > 1 && !replaceAll) {
            throw new CliError(`old_text 在 ${relativePath} 里出现了 ${count} 次，无法确定改哪一处`, {
              code: "ambiguous_edit",
              hint: "给 old_text 加上更多上下文使其唯一，或设置 replace_all: true 替换全部。",
            });
          }
          const next = replaceAll ? current.split(oldText).join(newText) : current.replace(oldText, () => newText);
          await protectProjectBeforeChange(projectDir, `编辑 ${relativePath} 前自动留存`);
          if (isPage) await backupValidPageBeforeChange(projectDir, next);
          await atomicWriteFile(target, next);
          return { occurrences: count, updated: next };
        });
        const previewUrl = previewUrlOf(projectDir);
        const replacements = replaceAll ? occurrences : 1;
        return {
          content: [
            {
              type: "text",
              text: jsonText({
                success: true,
                mode: "edit",
                project: basename(projectDir),
                file: relativePath,
                path: target,
                replacements,
                bytes: Buffer.byteLength(updated, "utf8"),
                ...(previewUrl === undefined ? {} : { previewUrl }),
              }),
            },
          ],
        };
      }

      case "preview_sheet":
        return (await executePreviewSheetTool(args, progressToken)).result;

      case "synth_audio": {
        const projectDir = await resolveProjectDir(cwd, requireString(args, "project"));
        const kindValue = requireString(args, "kind");
        if (kindValue !== "ambience" && kindValue !== "sfx") throw invalidArgs("kind 只能是 ambience 或 sfx");
        const kind = kindValue as "ambience" | "sfx";
        const style = requireString(args, "style");
        const durationMs = optionalNumber(args, "durationMs");
        const intensity = optionalNumber(args, "intensity");
        const volume = optionalNumber(args, "volume");
        const pace = optionalNumber(args, "pace");
        const tone = optionalNumber(args, "tone");
        const seed = optionalNumber(args, "seed");
        const id = optionalString(args, "id");
        const replace = args.replace !== false;
        const detail = detailOf(args);
        let generated: ReturnType<typeof generateProceduralAudio>;
        try {
          generated = generateProceduralAudio({
            kind,
            style,
            ...(durationMs === undefined ? {} : { durationMs }),
            ...(intensity === undefined ? {} : { intensity }),
            ...(volume === undefined ? {} : { volume }),
            ...(pace === undefined ? {} : { pace }),
            ...(tone === undefined ? {} : { tone }),
            ...(seed === undefined ? {} : { seed }),
          });
        } catch (error) {
          throw new McpToolError("INVALID_ARGS", error instanceof Error ? error.message : String(error));
        }
        const asset = await withProjectWrite(projectDir, async () => {
          await protectProjectBeforeChange(projectDir, "生成音频素材前自动留存");
          const record = await importAsset(projectDir, {
            content: generated.wav,
            filename: `${kind === "ambience" ? "bgm" : "sfx"}-${style}.wav`,
            kind: "audio",
            tags: ["procedural", kind, style],
            ...(id === undefined ? {} : { id }),
            replace,
          });
          const [registered] = await registerGeneratedAssets(projectDir, [
            { path: record.path, id: record.id, durationMs: generated.durationMs },
          ]);
          return registered ?? record;
        });
        const spec = {
          kind: generated.kind,
          style: generated.style,
          durationMs: generated.durationMs,
          sampleRate: generated.sampleRate,
          seed: generated.seed,
        };
        const payload =
          detail === "full"
            ? { success: true, project: basename(projectDir), asset, spec }
            : { success: true, project: basename(projectDir), asset: compactAsset(asset), spec };
        return { content: [{ type: "text", text: jsonText(payload) }] };
      }

      case "render_video": {
        const project = requireString(args, "project");
        const detail = detailOf(args);
        const output = optionalString(args, "output");
        const canvas = optionalString(args, "canvas");
        const resolution = optionalString(args, "resolution");
        if (resolution !== undefined && !isResolution(resolution)) {
          throw invalidArgs("参数 resolution 可选 720p / 1080p / 2k / 4k");
        }
        const fps = optionalPositiveInt(args, "fps");
        const projectDir = await resolveProjectDir(cwd, project);
        if (!existsSync(join(projectDir, PAGE_FILE))) {
          return toolError(
            new McpToolError("NO_PAGE", "项目还没有 page.html：先写页面并用 preview_sheet 自检，再导出成片。"),
          );
        }
        let lease: ExportLease;
        try {
          lease = await acquireExportLease(projectDir, {
            kind: "export",
            progress: 1,
            text: "准备导出…",
          });
        } catch (error) {
          if (error instanceof ExportBusyError) {
            throw new McpToolError("EXPORT_BUSY", error.message, {
              extra: { hint: "等待当前导出完成，或查看作品页中的导出进度。" },
            });
          }
          throw error;
        }
        let lastPhase = "";
        let lastBucket = -1;
        const onProgress = (progress: {
          phase: string;
          done: number;
          total: number;
          text: string;
        }): void => {
          lease.update({
            kind: "export",
            progress: exportPercent(progress),
            text: progress.text,
          });
          if (progress.phase !== lastPhase) {
            lastPhase = progress.phase;
            lastBucket = -1;
            sendProgress(progressToken, progress.done, progress.total > 0 ? progress.total : undefined, progress.text);
            return;
          }
          if (progress.total <= 0) return;
          const bucket = Math.floor((progress.done / progress.total) * 10);
          if (bucket === lastBucket) return;
          lastBucket = bucket;
          sendProgress(progressToken, progress.done, progress.total, progress.text);
        };
        try {
          const result = await commands.render({
            projectDir,
            ...(output === undefined ? {} : { output }),
            ...(canvas === undefined ? {} : { canvas }),
            ...(resolution === undefined ? {} : { resolution }),
            ...(fps === undefined ? {} : { fps }),
            onProgress,
          });
          const mp4 = normalizeProjectPath(result.output);
          await recordExport(projectDir, {
            mp4,
            durationMs: result.durationMs,
            width: result.width,
            height: result.height,
            ...(result.spec === undefined ? {} : { spec: result.spec }),
            ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
          }).catch(() => null);
          await ensureVideoCover(projectDir, mp4, { durationMs: result.durationMs }).catch(() => false);
          await lease.finish(null);
          const previewUrl = previewUrlOf(projectDir);
          const payload =
            detail === "full"
              ? { ...result, ...(previewUrl === undefined ? {} : { previewUrl }) }
              : {
                  success: result.success,
                  project: result.project,
                  dir: result.dir,
                  output: result.output,
                  outputPath: result.outputPath,
                  ...(result.spec === undefined ? {} : { spec: result.spec }),
                  width: result.width,
                  height: result.height,
                  fps: result.fps,
                  durationMs: result.durationMs,
                  totalFrames: result.totalFrames,
                  bytes: result.bytes,
                  durationSource: result.durationSource,
                  warnings: result.warnings,
                  elapsedMs: result.elapsedMs,
                  ...(result.timings === undefined ? {} : { timings: result.timings }),
                  ...(result.fingerprint === undefined ? {} : { fingerprint: result.fingerprint }),
                  technicalCheck: result.technicalCheck,
                  ...(previewUrl === undefined ? {} : { previewUrl }),
                };
          return {
            content: [
              {
                type: "text",
                text: jsonText(payload),
              },
            ],
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const code =
            typeof (error as { code?: unknown } | null)?.code === "string"
              ? (error as { code: string }).code
              : undefined;
          await lease
            .finish({
              ...(code === undefined ? {} : { code }),
              message,
              at: Date.now(),
            })
            .catch(() => undefined);
          throw error;
        }
      }

      case "synth_voice": {
        const project = requireString(args, "project");
        const projectDir = await resolveProjectDir(cwd, project);
        const detail = detailOf(args);
        const text = optionalString(args, "text");
        const id = optionalString(args, "id");
        const rawSegments = args.segments;
        if (text !== undefined && rawSegments !== undefined) throw invalidArgs("参数 text 与 segments 不能同时传入");
        let segments: VoiceSegmentInput[] | undefined;
        if (rawSegments !== undefined) {
          if (!Array.isArray(rawSegments) || rawSegments.length === 0) throw invalidArgs("参数 segments 需要是非空数组");
          segments = rawSegments.map((raw) => {
            const item = asObject(raw);
            const segmentText = requireString(item, "text");
            const segmentCaption = optionalString(item, "caption");
            const segmentSceneId = optionalString(item, "sceneId");
            return {
              text: segmentText,
              ...(optionalString(item, "id") === undefined ? {} : { id: optionalString(item, "id") }),
              ...(segmentCaption === undefined ? {} : { caption: segmentCaption }),
              ...(segmentSceneId === undefined ? {} : { sceneId: segmentSceneId }),
              ...(optionalString(item, "voice") === undefined ? {} : { voice: optionalString(item, "voice") }),
              ...(optionalNumber(item, "rate") === undefined ? {} : { rate: optionalNumber(item, "rate") }),
              ...(optionalNumber(item, "pitch") === undefined ? {} : { pitch: optionalNumber(item, "pitch") }),
              ...(optionalNumber(item, "volume") === undefined ? {} : { volume: optionalNumber(item, "volume") }),
              ...(optionalString(item, "emotion") === undefined ? {} : { emotion: optionalString(item, "emotion") }),
              ...(optionalString(item, "model") === undefined ? {} : { model: optionalString(item, "model") }),
              ...(optionalString(item, "endpoint") === undefined ? {} : { endpoint: optionalString(item, "endpoint") }),
            };
          });
        }
        if (text === undefined && segments === undefined) throw invalidArgs("参数需要 text 或 segments");
        const engine = optionalString(args, "engine");
        const voice = optionalString(args, "voice");
        const rate = optionalNumber(args, "rate");
        const pitch = optionalNumber(args, "pitch");
        const volume = optionalNumber(args, "volume");
        const emotion = optionalString(args, "emotion");
        const model = optionalString(args, "model");
        const endpoint = optionalString(args, "endpoint");
        const outputDir = optionalString(args, "outputDir");
        const gapMs = optionalNumber(args, "gapMs");
        if (gapMs !== undefined && (!Number.isInteger(gapMs) || gapMs < 0 || gapMs > 5000)) {
          throw invalidArgs("参数 gapMs 需要是 0–5000 的整数");
        }
        const force = optionalBoolean(args, "force");
        const normalize = optionalBoolean(args, "normalize");
        const fallback = optionalBoolean(args, "fallback");
        const result = await commands.voice({
          projectDir,
          ...(text === undefined ? {} : { text }),
          ...(id === undefined ? {} : { id }),
          ...(segments === undefined ? {} : { segments }),
          ...(engine === undefined ? {} : { engine }),
          ...(voice === undefined ? {} : { voice }),
          ...(rate === undefined ? {} : { rate }),
          ...(pitch === undefined ? {} : { pitch }),
          ...(volume === undefined ? {} : { volume }),
          ...(emotion === undefined ? {} : { emotion }),
          ...(model === undefined ? {} : { model }),
          ...(endpoint === undefined ? {} : { endpoint }),
          ...(outputDir === undefined ? {} : { outputDir }),
          ...(gapMs === undefined ? {} : { gapMs }),
          ...(force === undefined ? {} : { force }),
          ...(normalize === undefined ? {} : { normalize }),
          ...(fallback === undefined ? {} : { fallback }),
        });
        // 默认路径：旁白与字幕同步生成；只有明确传 generateCaptions: false 才跳过。
        const generateCaptions = optionalBoolean(args, "generateCaptions") !== false;
        const inputById = new Map<string, VoiceSegmentInput>();
        for (const segment of segments ?? []) {
          if (segment.id !== undefined) inputById.set(segment.id, segment);
        }
        const requestedSceneLinks = (segments ?? []).some((segment) => segment.sceneId !== undefined);
        const warnings = [...result.warnings];
        let captionsInfo: { count: number; file: string } | undefined;
        let linkedNarrations: number | undefined;
        if (requestedSceneLinks || generateCaptions) {
          await withProjectWrite(projectDir, async () => {
            if (requestedSceneLinks) {
              const composition = await readComposition(projectDir);
              if (composition) {
                const knownScenes = new Set(composition.scenes.map((scene) => scene.id));
                for (const segment of segments ?? []) {
                  if (segment.sceneId !== undefined && !knownScenes.has(segment.sceneId)) {
                    warnings.push(`sceneId 不存在：${segment.sceneId}（旁白 ${segment.id ?? "未命名"} 未关联场景）`);
                  }
                }
                const referenced = new Set<string>();
                for (const scene of composition.scenes) {
                  for (const ref of scene.narration) referenced.add(typeof ref === "string" ? ref : ref.id);
                }
                let linked = 0;
                const scenes = composition.scenes.map((scene) => {
                  const additions: { id: string }[] = [];
                  for (const segment of result.segments) {
                    const sceneId = segment.sceneId ?? inputById.get(segment.id)?.sceneId;
                    if (sceneId !== scene.id || referenced.has(segment.id)) continue;
                    referenced.add(segment.id);
                    additions.push({ id: segment.id });
                  }
                  if (additions.length === 0) return scene;
                  linked += additions.length;
                  return { ...scene, narration: [...scene.narration, ...additions] };
                });
                if (linked > 0) {
                  await protectProjectBeforeChange(projectDir, "关联旁白到场景前自动留存");
                  await writeComposition(projectDir, { ...composition, scenes });
                  linkedNarrations = linked;
                }
              }
            }
            if (generateCaptions) {
              try {
                await protectProjectBeforeChange(projectDir, "生成字目前自动留存");
                const document = await generateCaptionsFromNarration(projectDir, {
                  segments: result.segments.map((segment) => {
                    const input = inputById.get(segment.id);
                    const caption = segment.caption ?? input?.caption;
                    const sceneId = segment.sceneId ?? input?.sceneId;
                    return {
                      id: segment.id,
                      text: segment.text,
                      ...(caption === undefined ? {} : { caption }),
                      startMs: segment.startMs,
                      endMs: segment.endMs,
                      ...(sceneId === undefined ? {} : { sceneId }),
                    };
                  }),
                });
                captionsInfo = { count: document.cues.length, file: CAPTIONS_FILE };
              } catch (error) {
                // 旁白已经合成成功，不因字幕生成失败丢弃结果；把原因放进 warnings 让 Agent 决定是否补跑。
                warnings.push(`自动生成字幕失败：${error instanceof Error ? error.message : String(error)}`);
              }
            }
          });
        }
        const previewUrl = previewUrlOf(projectDir);
        const payload =
          detail === "full"
            ? {
                ...result,
                warnings,
                ...(captionsInfo === undefined ? {} : { captions: captionsInfo }),
                ...(linkedNarrations === undefined ? {} : { linkedNarrations }),
                ...(previewUrl === undefined ? {} : { previewUrl }),
              }
            : {
                success: result.success,
                project: result.project,
                manifest: result.manifest,
                manifestPath: result.manifestPath,
                gapMs: result.gapMs,
                generated: result.generated,
                cached: result.cached,
                warnings,
                ...(captionsInfo === undefined ? {} : { captions: captionsInfo }),
                ...(linkedNarrations === undefined ? {} : { linkedNarrations }),
                segments: result.segments.map((segment) => ({
                  id: segment.id,
                  text: segment.text,
                  ...(segment.caption === undefined ? {} : { caption: segment.caption }),
                  ...(segment.sceneId === undefined ? {} : { sceneId: segment.sceneId }),
                  file: segment.file,
                  startMs: segment.startMs,
                  endMs: segment.endMs,
                  durationMs: segment.durationMs,
                  generated: result.generated.includes(segment.id),
                  cached: result.cached.includes(segment.id),
                })),
                ...(previewUrl === undefined ? {} : { previewUrl }),
              };
        return {
          content: [
            {
              type: "text",
              text: jsonText(payload),
            },
          ],
        };
      }

      default:
        throw new RpcError(RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
    }
  };

  const listResources = async (): Promise<ResourceDefinition[]> => {
    const index = await guideIndex();
    return index.list().map((guide) => ({
      uri: `flying-free://skills/${guide.name}`,
      name: guide.name,
      title: guide.title,
      description: guide.description,
      mimeType: "text/markdown",
    }));
  };

  const readResource = async (uri: string): Promise<{ contents: { uri: string; mimeType: string; text: string }[] }> => {
    const skillsPrefix = "flying-free://skills/";
    if (uri.startsWith(skillsPrefix)) {
      const name = decodeURIComponent(uri.slice(skillsPrefix.length));
      const guide: Guide | undefined = (await guideIndex()).get(name);
      if (!guide) throw new RpcError(RPC_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
      return { contents: [{ uri, mimeType: "text/markdown", text: guide.source }] };
    }
    throw new RpcError(RPC_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
  };

  const handleRequest = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
        const protocolVersion =
          options.protocolVersion ??
          (requested !== undefined && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
            ? requested
            : LATEST_PROTOCOL_VERSION);
        return {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
            logging: {},
          },
          serverInfo: { name: SERVER_NAME, version: serverVersion },
          instructions: SERVER_INSTRUCTIONS,
        };
      }

      case "ping":
        return {};

      case "logging/setLevel":
        return {};

      case "tools/list":
        return { tools: TOOLS };

      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string" || name === "") throw new RpcError(RPC_INVALID_PARAMS, "tools/call 需要 name");
        const tool = TOOLS.find((item) => item.name === name);
        if (!tool) throw new RpcError(RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
        const rawArgs = params.arguments;
        if (
          rawArgs !== undefined &&
          rawArgs !== null &&
          (typeof rawArgs !== "object" || Array.isArray(rawArgs))
        ) {
          return toolError(new McpToolError("INVALID_ARGS", "工具参数需要是 JSON 对象。"));
        }
        const args = asObject(rawArgs);
        const validation = validateArguments(args, tool.inputSchema);
        if (validation) return toolError(new McpToolError("INVALID_ARGS", validation));
        const meta = asObject(params._meta);
        const startedAt = Date.now();
        let toolResult: ToolResult;
        try {
          toolResult = await runTool(name, args, meta.progressToken);
        } catch (error) {
          await recordPerfOf(cwd, name, args, Date.now() - startedAt, 0, 0).catch(() => undefined);
          if (error instanceof RpcError) throw error;
          return toolError(error);
        }
        const textChars = toolResult.content.reduce((sum, item) => (item.type === "text" ? sum + item.text.length : sum), 0);
        const images = toolResult.content.filter((item) => item.type === "image").length;
        await recordPerfOf(cwd, name, args, Date.now() - startedAt, textChars, images).catch(() => undefined);
        return toolResult;
      }

      case "resources/list":
        return { resources: await listResources() };

      case "resources/templates/list":
        return { resourceTemplates: [] };

      case "resources/read": {
        const uri = params.uri;
        if (typeof uri !== "string" || uri === "") throw new RpcError(RPC_INVALID_PARAMS, "resources/read 需要 uri");
        return await readResource(uri);
      }

      case "prompts/list":
        return promptListResult();

      case "prompts/get": {
        const name = params.name;
        if (typeof name !== "string" || name === "") throw new RpcError(RPC_INVALID_PARAMS, "prompts/get 需要 name");
        const prompt = PROMPTS.find((item) => item.name === name);
        if (!prompt) throw new RpcError(RPC_INVALID_PARAMS, `Unknown prompt: ${name}`);
        const rawArgs = asObject(params.arguments);
        const args: Record<string, string> = {};
        for (const arg of prompt.arguments) {
          const value = rawArgs[arg.name];
          if (typeof value === "string" && value.trim() !== "") args[arg.name] = value;
          else if (arg.required === true) {
            throw new RpcError(RPC_INVALID_PARAMS, `prompts/get 缺少必填参数：${arg.name}`);
          }
        }
        return {
          description: prompt.description,
          messages: [{ role: "user", content: { type: "text", text: prompt.render(args) } }],
        };
      }

      default:
        throw new RpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  };

  const handleObject = async (message: unknown): Promise<JsonRpcResponse | null> => {
    const record = asObject(message);
    if (typeof record.method !== "string") {
      // 客户端发来的响应或无效消息：不回应
      return null;
    }
    const method = record.method;
    const hasId = record.id !== undefined;
    const id: JsonRpcId = hasId && (typeof record.id === "string" || typeof record.id === "number" || record.id === null)
      ? (record.id as JsonRpcId)
      : null;
    if (!hasId) return null; // 通知：notifications/initialized、notifications/cancelled 等无需回应

    try {
      const params = asObject(record.params);
      const result = await handleRequest(method, params);
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (error instanceof RpcError) return errorResponse(id, error.code, error.message);
      return errorResponse(id, RPC_INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
    }
  };

  const handleMessage = async (message: unknown): Promise<JsonRpcResponse | unknown[] | null> => {
    if (Array.isArray(message)) {
      const responses: unknown[] = [];
      for (const item of message) {
        const response = await handleMessage(item);
        if (response === null) continue;
        if (Array.isArray(response)) responses.push(...response);
        else responses.push(response);
      }
      return responses.length === 0 ? null : responses;
    }
    if (message === null || typeof message !== "object") {
      return errorResponse(null, RPC_INVALID_REQUEST, "Invalid Request");
    }
    return await handleObject(message);
  };

  const handleLine = async (line: string): Promise<string | null> => {
    const trimmed = line.trim();
    if (trimmed === "") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return JSON.stringify(errorResponse(null, RPC_PARSE_ERROR, "Parse error"));
    }
    const response = await handleMessage(parsed);
    return response === null ? null : JSON.stringify(response);
  };

  return { handleMessage, handleLine };
};
