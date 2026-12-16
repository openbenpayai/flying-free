/**
 * 阶段状态机（docs/workflow-design.md）。
 *
 * - 阶段由确定性信号推进：工具的 `tool_end`、UI 动作、导出结果；**不解析模型文本**。
 * - 状态落盘 `<项目>/.ff/state/workflow-state.json`（原子写），模型不读不写。
 * - `observe` / `apply` 是同步的纯状态变更 + 一次落盘；调用方（server）负责把迁移翻译成
 *   system section 替换、note 与事件。
 *
 * 本文件不依赖 `src/server/`，只依赖类型。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentMessage } from "../agent/types.ts";
import { PAGE_FILE } from "../artifacts.ts";

export const STAGES = ["brief", "directions", "generate", "revise", "deliver"] as const;
export type Stage = (typeof STAGES)[number];

export const isStage = (value: unknown): value is Stage =>
  typeof value === "string" && (STAGES as readonly string[]).includes(value);

export interface StageSpec {
  id: Stage;
  label: string;
  /** 本阶段硬拦的工具名；不在表里的一律放行 */
  blockedTools: readonly string[];
  /** 被拦时告诉模型"现在应该做的" */
  nextHint: string;
  /** 进 system section `stage` 的指令（≤ 15 行）；`{{web}}` 由可用性渲染（见 `Workflow.instruction`） */
  instruction: string;
}

const EXPENSIVE = ["build_page", "preview_sheet", "synth_voice", "synth_music", "render_video"] as const;

/**
 * 「方向」阶段拦的：出页 / 配音配乐 / 导出。`preview_sheet` 从「方向」起放行——
 * 草稿也是要给用户看的真页面（选稿面板直接渲染成缩略图），模板正文也要求写完自检；
 * 拦着的话模型每批草稿都会撞一次闸门。它不驱动任何阶段迁移，放行不影响状态机。
 */
const DIRECTIONS_BLOCKED = EXPENSIVE.filter((tool) => tool !== "preview_sheet");

export const STAGE_SPECS: Record<Stage, StageSpec> = {
  brief: {
    id: "brief",
    label: "简报",
    blockedTools: [...EXPENSIVE, "save_drafts"],
    nextHint: "向用户问清需求缺口、收集资料，然后用 ask_choice 请用户确认需求（确认选项带 action: confirm_brief）。",
    instruction: [
      "当前阶段：简报（第 1 / 5 阶段）",
      "目标：问清需求缺口，采集必要资料。",
      "创作题材不设限：教学、科研、数据、商业、营销、创意、生活都可以做；先判断题材领域——教学 read_skill(\"education\")、科研 read_skill(\"research\")、商业 read_skill(\"business\")，在需求阶段先读领域技能，再按它的专业规范问缺口与采集资料。",
      "产出物：brief.json（你写，用于给成片命名）、research.json（由系统汇总）。",
      "写完 brief.json：{ \"title\": \"成片名\" }。先分析用户需求，再起 8–20 字的精简名（主体 + 形式，如「仁仁宠物医院-开业邀请函」「周末郊游邀请页」），不要照抄用户原话；确认需求前写好，需求变了同步改。",
      "可以做：read_file / list_dir / write_file / edit_file / {{web}} / read_skill / ask_choice / spawn_subagents。",
      "不要做：不要出页、不要配音配乐、不要导出——这些工具现在不可用。",
      "停点：需求问清、资料够用之后，简短说明理解到的需求，然后调用 ask_choice 让用户选下一步。",
      "确认用的 ask_choice 至少两个选项：「确认无误」（action: confirm_brief）、「需求已清楚，直接给方向」（action: skip_brief）和「需要调整」（不带 action）。",
      "用户选中带 action 的选项后，系统会自动推进到下一阶段并把结果告诉你，你接着做下一阶段的事。",
      "不要再让用户去界面上点按钮，也不要自己推进到下一阶段、修改任何状态文件。",
    ].join("\n"),
  },
  directions: {
    id: "directions",
    label: "方向",
    blockedTools: DIRECTIONS_BLOCKED,
    nextHint:
      "给出 2–3 个方向草稿并写入 drafts.json，然后用 ask_choice 让用户选方向（选项带 action: select_draft:<草稿 id>）或再来一批（action: request_more_directions）。",
    instruction: [
      "当前阶段：方向（第 2 / 5 阶段）",
      "目标：基于已确认的需求，给出 2–3 个方向草稿供用户选择。",
      "产出物：drafts.json。严格按这个 schema 写（顶层数组键必须是 versions，系统只认它）：",
      "  { \"comparisonDimensions\": [\"对比维度\"], \"versions\": [ { \"id\": \"A\", \"name\": \"方向名\", \"recommended\": true, \"recommendReason\": \"为什么推荐\", \"tags\": [\"标签\"], \"highlights\": { \"对比维度\": \"一句话对比\" }, \"file\": \"drafts/A.html\" } ] }",
      "  id 用 A / B / C；除 id 和 name 外都可省略，写了就原样渲染到选稿面板。selected 由系统在你选稿时写回，不要自己写。",
      "可以做：read_file / list_dir / write_file / edit_file / {{web}} / preview_sheet / ask_choice / spawn_subagents（并行起草）。",
      "自检：每个草稿写完用 preview_sheet 看一眼拼图（画幅、溢出、首屏、报错），有问题先改再让用户选。",
      "不要做：不要出页、不要配音配乐、不要导出——这些工具现在不可用。",
      "停点：草稿写好后，简述每个方向的差异，然后调用 ask_choice 让用户选下一步。",
      "选项：每个方向一个（label 写方向名，action 写 select_draft:<草稿 id>，如 select_draft:B；id 必须和 drafts.json 里 versions[].id 完全一致），再加「这批都不合适，再来一批」（action: request_more_directions）。",
      "选了方向，系统会推进到「生成」并把结果告诉你；选了「再来一批」，你就直接再出一批新草稿，再用 ask_choice 问。",
      "不要替用户选，也不要自己推进到下一阶段、修改任何状态文件。",
    ].join("\n"),
  },
  generate: {
    id: "generate",
    label: "生成",
    blockedTools: ["render_video"],
    nextHint: "先把已选方向做成第一版页面；做完用 ask_choice 让用户选下一步（导出成片带 action: start_export）。",
    instruction: [
      "当前阶段：生成（第 3 / 5 阶段）",
      "目标：把已选方向做成第一版可预览的页面。",
      `产出物：${PAGE_FILE}（单文件，样式与脚本都内联；写出来就会在右侧画布预览）。`,
      "要让成片时长可控，在 <html> 上写 data-duration-ms=\"毫秒数\"；不写就按页面动画的最晚结束时间算，都没有则默认 5 秒。",
      "可以做：read_file / list_dir / write_file / edit_file / {{web}} / synth_voice / spawn_subagents / preview_sheet / ask_choice。",
      "自检：写完用 preview_sheet 看一眼拼图（画幅、溢出、首屏、时长、报错），有问题先改再交付。",
      "不要做：不要自己调 render_video 导出——导出由用户决定，见停点。",
      `停点：写出 ${PAGE_FILE} 后（系统会自动进入「修改」阶段），说明做了什么、还有哪些待确认，然后调用 ask_choice 让用户选下一步。`,
      "选项至少两个：「导出成片」（action: start_export）和「先改几处」（不带 action）。",
      "选了导出，系统会起导出并推进到「交付」；选了别的，按用户的反馈继续。",
      "不要自己推进到下一阶段，也不要修改任何状态文件。",
    ].join("\n"),
  },
  revise: {
    id: "revise",
    label: "修改",
    blockedTools: ["render_video"],
    nextHint: "按用户的反馈修改页面；每轮改完用 ask_choice 让用户选下一步（导出成片带 action: start_export）。",
    instruction: [
      "当前阶段：修改（第 4 / 5 阶段）",
      "目标：按用户的反馈逐轮修改页面。",
      `产出物：更新后的 ${PAGE_FILE}（改完即在右侧画布预览）。`,
      "如果改了主体或活动名，顺手更新 brief.json 的 title（它决定成片文件名）。",
      "可以做：read_file / list_dir / write_file / edit_file / {{web}} / synth_voice / spawn_subagents / preview_sheet / ask_choice。",
      "自检：每轮改完用 preview_sheet 复看受影响的画面，确认没改坏再交付。",
      "不要做：不要主动调 render_video 导出——导出由用户决定，见停点。",
      "停点：每轮改完说明改了什么，然后调用 ask_choice 让用户选下一步。",
      "选项至少两个：「导出成片」（action: start_export）和「继续修改」（不带 action）。",
      "选了导出，系统会起导出并推进到「交付」；选了别的，等用户的下一条反馈。",
      "不要自己推进到下一阶段，也不要修改任何状态文件。",
    ].join("\n"),
  },
  deliver: {
    id: "deliver",
    label: "交付",
    // 导出由 start_export / UI 导出条自己起 job；模型再调 render_video 会并行导第二份
    blockedTools: ["render_video"],
    nextHint: "导出已由系统启动：等导出结果回来，报告实测规格，再用 ask_choice 问用户下一步。",
    instruction: [
      "当前阶段：交付（第 5 / 5 阶段）",
      "目标：核对系统已经启动的导出结果并报告实测规格。",
      "产出物：mp4（由系统导出，不需要你调 render_video）。",
      "可以做：全部工具，但 render_video 已被拦截，不要自己再导出。",
      "不要做：不要调 render_video——导出已由系统启动，等导出结果即可。",
      "停点：导出完成后报告实测规格（时长、分辨率、体积），再用 ask_choice 问用户下一步。",
      "选项至少两个：「再改一轮」和「就这样，交付」（都不带 action）。",
      "导出完成或失败后系统会把阶段退回「修改」，你按用户的反馈继续。",
    ].join("\n"),
  },
};

export interface InstructionOptions {
  /** 联网搜索配好没有：没配就只提 `web_fetch`，免得模型去调一个根本没声明的工具 */
  webSearch?: boolean;
}

/** `{{web}}` 的两种渲染：`web_search / web_fetch` 或 `web_fetch`。 */
export const renderInstruction = (spec: StageSpec, options: InstructionOptions = {}): string => {
  const web = options.webSearch === false ? "web_fetch" : "web_search / web_fetch";
  return spec.instruction.split("{{web}}").join(web);
};

export interface WorkflowState {
  version: 1;
  stage: Stage;
  enteredAt: number;
  /** 本阶段内的 run 次数（`request_more_directions` 会加一） */
  runsInStage: number;
  draftsReady: boolean;
  selectedDraftId?: string;
  lastExport?: { at: number; mp4: string; durationMs: number };
  /** 已处理信号的幂等键（最近 N 个）；重放同一信号不会重复迁移 */
  recent: string[];
  /** 任何落盘变化 +1，前端对账用 */
  revision: number;
}

export type TransitionReason =
  | "brief_confirmed"
  | "draft_selected"
  | "first_page_built"
  | "export_requested"
  | "export_done"
  | "reverted"
  | "recovered";

export interface Transition {
  from: Stage;
  to: Stage;
  reason: TransitionReason;
  at: number;
}

/** 本轮实现的 UI 动作。`revert` 依赖快照，见设计稿 §8。 */
export type WorkflowAction =
  | { type: "confirm_brief" }
  | { type: "skip_brief" }
  | { type: "select_draft"; draftId: string }
  | { type: "request_more_directions" }
  /** 导出成片：**不过模型**（不产生 user 消息），只落 note + 换阶段指令；导出 job 由 server 起 */
  | { type: "start_export" };

/**
 * 允许挂在 `ask_choice` 选项上的阶段动作：模型问用户、用户选中后由服务端执行。
 * 带参数的只有选稿，写成 `select_draft:<草稿 id>`（如 `select_draft:B`）；其余是不带参数的裸名字。
 * 导出（`start_export`）也走这条路：选中后由服务端起导出 job。
 */
export const CHOICE_ACTIONS = ["confirm_brief", "skip_brief", "request_more_directions", "select_draft", "start_export"] as const;
export type ChoiceAction = (typeof CHOICE_ACTIONS)[number];

export const isChoiceAction = (value: unknown): value is ChoiceAction =>
  typeof value === "string" && (CHOICE_ACTIONS as readonly string[]).includes(value);

/** 选项上的 `action` 字符串 → 阶段动作；未知名字 / 缺参数 / 多余参数都返回 undefined。 */
export const parseChoiceAction = (value: unknown): WorkflowAction | undefined => {
  if (typeof value !== "string") return undefined;
  const separator = value.indexOf(":");
  const name = separator === -1 ? value : value.slice(0, separator);
  const argument = separator === -1 ? "" : value.slice(separator + 1).trim();
  if (!isChoiceAction(name)) return undefined;
  if (name === "select_draft") return argument === "" ? undefined : { type: "select_draft", draftId: argument };
  return argument === "" ? { type: name } : undefined;
};

export type WorkflowSignal =
  | { kind: "tool_end"; key: string; toolName: string; isError: boolean; details?: unknown }
  | { kind: "action"; key: string; action: WorkflowAction }
  | { kind: "export_done"; key: string; mp4: string; durationMs: number }
  | { kind: "export_error"; key: string };

/** `note.meta` 的约定（设计稿 §10）。 */
export type NoteMeta =
  | { type: "action"; action: WorkflowAction["type"]; draftId?: string }
  | { type: "stage_changed"; from: Stage; to: Stage; reason: TransitionReason };

export class WorkflowError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "WorkflowError";
    this.status = status;
  }
}

export interface ApplyResult {
  /** 要追加到 transcript 的 user 消息（模型需要知道用户做了什么）；空串 = 不过模型 */
  userText: string;
  /** 动作审计 note */
  note: { text: string; meta: NoteMeta };
  transition: Transition | null;
}

export interface LoadOptions {
  /** 状态文件缺失 / 损坏时，从 transcript 的 note 与 toolResult 重建 */
  transcript?: readonly AgentMessage[];
  /** 仍然没有状态时，按磁盘产物推断一个起点（旧项目降级兜底） */
  infer?: () => Promise<Stage | null>;
}

const RECENT_LIMIT = 100;
export const STATE_FILE = join(".ff", "state", "workflow-state.json");
const LEGACY_FILE = "workflow-state.json";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const freshState = (stage: Stage = "brief", now = Date.now()): WorkflowState => ({
  version: 1,
  stage,
  enteredAt: now,
  runsInStage: 0,
  draftsReady: false,
  recent: [],
  revision: 0,
});

const readJsonFile = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
};

/** 把磁盘上的 JSON 规整成 WorkflowState；不合法返回 undefined。 */
const parseState = (value: unknown): WorkflowState | undefined => {
  if (!isRecord(value) || !isStage(value.stage)) return undefined;
  const state: WorkflowState = {
    version: 1,
    stage: value.stage,
    enteredAt: typeof value.enteredAt === "number" ? value.enteredAt : Date.now(),
    runsInStage: typeof value.runsInStage === "number" ? value.runsInStage : 0,
    draftsReady: value.draftsReady === true,
    recent: Array.isArray(value.recent) ? value.recent.filter((item): item is string => typeof item === "string") : [],
    revision: typeof value.revision === "number" ? value.revision : 0,
  };
  if (typeof value.selectedDraftId === "string") state.selectedDraftId = value.selectedDraftId;
  if (isRecord(value.lastExport) && typeof value.lastExport.mp4 === "string") {
    state.lastExport = {
      at: typeof value.lastExport.at === "number" ? value.lastExport.at : 0,
      mp4: value.lastExport.mp4,
      durationMs: typeof value.lastExport.durationMs === "number" ? value.lastExport.durationMs : 0,
    };
  }
  return state;
};

/** 只读状态文件（不做任何恢复）；缺失或损坏返回 undefined。给 project.ts 的快照用。 */
export const readStateFile = async (projectDir: string): Promise<WorkflowState | undefined> =>
  parseState(await readJsonFile(join(projectDir, STATE_FILE)));

/** 旧版：项目根目录的 workflow-state.json（agent 自己写的）。只取阶段；`research` 并入 `brief`。 */
export const readLegacyStage = async (projectDir: string): Promise<Stage | undefined> => {
  const value = await readJsonFile(join(projectDir, LEGACY_FILE));
  if (!isRecord(value) || typeof value.stage !== "string") return undefined;
  if (value.stage === "research") return "brief";
  return isStage(value.stage) ? value.stage : undefined;
};

/** 从 transcript 重建（状态文件丢了时）。note 的 `stage_changed` 给阶段，toolResult 给 draftsReady。 */
const rebuildFromTranscript = (messages: readonly AgentMessage[]): WorkflowState | undefined => {
  let stage: Stage | undefined;
  let draftsReady = false;
  let selectedDraftId: string | undefined;
  for (const message of messages) {
    if (message.role === "note") {
      const meta = message.meta;
      if (!isRecord(meta)) continue;
      if (meta.type === "stage_changed" && isStage(meta.to)) {
        stage = meta.to;
        // 回到 brief / directions 意味着之前的选定作废
        if (meta.to === "brief" || meta.to === "directions") selectedDraftId = undefined;
      } else if (meta.type === "action" && meta.action === "select_draft" && typeof meta.draftId === "string") {
        selectedDraftId = meta.draftId;
      } else if (meta.type === "action" && meta.action === "request_more_directions") {
        draftsReady = false;
      }
    } else if (message.role === "toolResult" && message.toolName === "save_drafts" && !message.isError) {
      draftsReady = true;
    }
  }
  if (stage === undefined) return undefined;
  const state = freshState(stage);
  state.draftsReady = draftsReady;
  if (selectedDraftId !== undefined) state.selectedDraftId = selectedDraftId;
  return state;
};

const actionLabel = (action: WorkflowAction): string => {
  switch (action.type) {
    case "confirm_brief":
      return "需求已确认，请给出方向草稿。";
    case "skip_brief":
      return "需求已经清楚，直接给方向草稿。";
    case "select_draft":
      return `我选方向 ${action.draftId}。`;
    case "request_more_directions":
      return "这批方向都不合适，请再来一批。";
    case "start_export":
      return ""; // 导出不过模型：没有 user 消息
  }
};

export class Workflow {
  readonly projectDir: string;
  private current: WorkflowState;
  private writing: Promise<void> = Promise.resolve();

  private constructor(projectDir: string, state: WorkflowState) {
    this.projectDir = projectDir;
    this.current = state;
  }

  get state(): Readonly<WorkflowState> {
    return this.current;
  }

  /**
   * 恢复顺序：状态文件 → 旧版根目录文件 → transcript 的 note → 磁盘产物推断 → 默认 `brief`。
   * 不是从状态文件读到的，都会立刻写回新路径（旧项目一次性迁移）。
   */
  static async load(projectDir: string, options: LoadOptions = {}): Promise<Workflow> {
    const fromFile = await readStateFile(projectDir);
    if (fromFile) return new Workflow(projectDir, fromFile);

    const fromTranscript = options.transcript ? rebuildFromTranscript(options.transcript) : undefined;
    let state = fromTranscript;
    if (!state) {
      const legacy = await readLegacyStage(projectDir);
      if (legacy) state = freshState(legacy);
    }
    if (!state) {
      const inferred = await options.infer?.().catch(() => null);
      state = freshState(inferred ?? "brief");
    }
    const workflow = new Workflow(projectDir, state);
    await workflow.save();
    return workflow;
  }

  get spec(): StageSpec {
    return STAGE_SPECS[this.current.stage];
  }

  /** 阶段指令（`{{web}}` 按联网搜索是否配好渲染，见 `renderInstruction`）。 */
  instruction(options: InstructionOptions = {}): string {
    return renderInstruction(this.spec, options);
  }

  /** 阶段硬拦，给 `ToolGuard` 用。 */
  canCall(tool: string): { block: boolean; reason?: string } {
    const spec = this.spec;
    if (!spec.blockedTools.includes(tool)) return { block: false };
    const allowedIn = STAGES.filter((stage) => !STAGE_SPECS[stage].blockedTools.includes(tool)).map(
      (stage) => `「${STAGE_SPECS[stage].label}」`,
    );
    const where = allowedIn.length > 0 ? `要到${allowedIn.join("或")}阶段才可用` : "当前不可用";
    return {
      block: true,
      reason: `当前处于「${spec.label}」阶段，${tool} ${where}。\n现在应该做的是：${spec.nextHint}`,
    };
  }

  /**
   * 处理一个信号，返回本次发生的迁移（无则 null）。同一个 `key` 重复投递是空操作。
   * 状态变化后会落盘（等待 `flush()` 可确认写完）。
   */
  observe(signal: WorkflowSignal, now = Date.now()): Transition | null {
    if (this.current.recent.includes(signal.key)) return null;
    const before = this.current.revision;
    const transition = this.handle(signal, now);
    this.current.recent = [...this.current.recent, signal.key].slice(-RECENT_LIMIT);
    // 即使没有迁移也记键并落盘：保证崩溃重启后重放不会二次处理
    this.current.revision = before + 1;
    this.scheduleSave();
    return transition;
  }

  private handle(signal: WorkflowSignal, now: number): Transition | null {
    const state = this.current;
    switch (signal.kind) {
      case "tool_end": {
        if (signal.isError) return null;
        if (signal.toolName === "save_drafts") {
          state.draftsReady = true;
          return null;
        }
        if (signal.toolName === "build_page") {
          const ok = isRecord(signal.details) && signal.details.ok === true;
          if (ok && state.stage === "generate") return this.move("revise", "first_page_built", now);
          return null;
        }
        // 没有 build_page 时，第一版页面是 agent 手写的 page.html：写出来就算「生成」完成
        if ((signal.toolName === "write_file" || signal.toolName === "edit_file") && state.stage === "generate") {
          const path = isRecord(signal.details) ? signal.details.path : undefined;
          if (path === PAGE_FILE) return this.move("revise", "first_page_built", now);
          return null;
        }
        if (signal.toolName === "render_video") {
          if (state.stage !== "deliver") return null;
          const details = isRecord(signal.details) ? signal.details : {};
          state.lastExport = {
            at: now,
            mp4: typeof details.mp4 === "string" ? details.mp4 : "",
            durationMs: typeof details.durationMs === "number" ? details.durationMs : 0,
          };
          return this.move("revise", "export_done", now);
        }
        return null;
      }
      case "action":
        return this.handleAction(signal.action, now);
      case "export_done": {
        if (state.stage !== "deliver") return null;
        state.lastExport = { at: now, mp4: signal.mp4, durationMs: signal.durationMs };
        return this.move("revise", "export_done", now);
      }
      case "export_error":
        return state.stage === "deliver" ? this.move("revise", "export_done", now) : null;
    }
  }

  private handleAction(action: WorkflowAction, now: number): Transition | null {
    const state = this.current;
    switch (action.type) {
      case "confirm_brief":
      case "skip_brief":
        return state.stage === "brief" ? this.move("directions", "brief_confirmed", now) : null;
      case "select_draft":
        if (state.stage !== "directions") return null;
        state.selectedDraftId = action.draftId;
        return this.move("generate", "draft_selected", now);
      case "request_more_directions":
        if (state.stage !== "directions") return null;
        state.runsInStage += 1;
        state.draftsReady = false;
        return null;
      case "start_export":
        // 已经在交付中（同一个导出 job 重复触发）不再迁移
        return state.stage === "deliver" ? null : this.move("deliver", "export_requested", now);
    }
  }

  private move(to: Stage, reason: TransitionReason, now: number): Transition {
    const from = this.current.stage;
    this.current.stage = to;
    this.current.enteredAt = now;
    this.current.runsInStage = 0;
    // 回到 brief / directions 意味着之前的选定与草稿作废
    if (to === "brief" || to === "directions") {
      delete this.current.selectedDraftId;
      if (to === "brief") this.current.draftsReady = false;
    }
    return { from, to, reason, at: now };
  }

  /**
   * UI 动作入口。阶段不对返回 `WorkflowError(409)`，**不改状态**。
   * `key` 由调用方给（通常是动作的 note 在 transcript 里的唯一标识），保证重放幂等。
   */
  /** 只校验、不改状态：阶段不对抛 `WorkflowError(409)`，参数不对抛 400，未实现抛 501。 */
  validate(action: WorkflowAction): void {
    const stage = this.current.stage;
    switch (action.type) {
      case "confirm_brief":
      case "skip_brief":
        if (stage !== "brief") throw new WorkflowError(409, `只能在「简报」阶段${action.type === "skip_brief" ? "跳过" : "确认"}需求，当前是「${this.spec.label}」`);
        break;
      case "select_draft":
        if (stage !== "directions") throw new WorkflowError(409, `只能在「方向」阶段选定方向，当前是「${this.spec.label}」`);
        if (typeof action.draftId !== "string" || action.draftId.trim() === "") throw new WorkflowError(400, "draftId 不能为空");
        break;
      case "request_more_directions":
        if (stage !== "directions") throw new WorkflowError(409, `只能在「方向」阶段要求再来一批，当前是「${this.spec.label}」`);
        break;
      case "start_export":
        // 设计稿是 revise → deliver；没有 build_page 时页面可能在「生成」阶段就写好了，所以也放行
        if (stage !== "revise" && stage !== "generate") {
          throw new WorkflowError(409, `只能在「生成」或「修改」阶段导出（先有页面），当前是「${this.spec.label}」`);
        }
        break;
      default:
        throw new WorkflowError(501, `动作尚未实现：${(action as { type: string }).type}`);
    }
  }

  apply(action: WorkflowAction, key: string, now = Date.now()): ApplyResult {
    this.validate(action);
    const transition = this.observe({ kind: "action", key, action }, now);
    const text = actionLabel(action);
    return {
      userText: text,
      note: {
        text: `用户动作：${action.type}`,
        meta: {
          type: "action",
          action: action.type,
          ...(action.type === "select_draft" ? { draftId: action.draftId } : {}),
        },
      },
      transition,
    };
  }

  /** 迁移的审计 note（落进 transcript，崩溃后重建阶段用）。 */
  static transitionNote(transition: Transition): { text: string; meta: NoteMeta } {
    return {
      text: `阶段：${STAGE_SPECS[transition.from].label} → ${STAGE_SPECS[transition.to].label}`,
      meta: { type: "stage_changed", from: transition.from, to: transition.to, reason: transition.reason },
    };
  }

  private scheduleSave(): void {
    // 落盘失败不能静默：状态文件写不下去，重启后阶段就回到旧值，用户看到的是"白改了"
    this.writing = this.writing.then(() => this.write()).catch((error: unknown) => {
      console.error("[workflow] 阶段状态落盘失败：", error instanceof Error ? error.message : error);
    });
  }

  private async save(): Promise<void> {
    this.scheduleSave();
    await this.flush();
  }

  /** 等待所有已排队的落盘完成。 */
  async flush(): Promise<void> {
    await this.writing;
  }

  private async write(): Promise<void> {
    const file = join(this.projectDir, STATE_FILE);
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(this.current, null, 2)}\n`, "utf8");
    await rename(tmp, file);
  }
}
