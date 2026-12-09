/**
 * 界面状态：演示状态、右侧页签、画布、导出进度、浮层、项目列表。
 *
 * 只有**后端还没有接口**的部分放这里（资料 / 选稿 / 文件 / 导出 / 设置 / 目录选择器）；
 * 会话链路在 `sessionStore.ts`。两边通过组件组合，不互相依赖。
 */
import { create } from "zustand";
import { demoFs, demoProjects, type DemoProject, type DemoFsNode } from "../data/demo.ts";
import type { PanelTab } from "./protocol.ts";

export type DemoState = "empty" | "running" | "drafts" | "preview";
export type CanvasMode = "page" | "video";
export type SettingsTab = "general" | "models" | "agents" | "plugins" | "keys";

export const FRAMES = 6;

/** 每个演示状态下：当前阶段、右侧面板默认页签、状态文案、项目名（原型 `STATE`）。 */
export const DEMO_STATE_CONFIG: Record<
  DemoState,
  { stage: number; tab: PanelTab; meta: string; title: string; status: "idle" | "running" | "waiting" | "done"; statusText: string }
> = {
  empty: { stage: -1, tab: "stage", meta: "草稿已保存", title: "未命名项目", status: "idle", statusText: "就绪" },
  running: { stage: 1, tab: "research", meta: "正在生成", title: "咖啡新品上市页", status: "running", statusText: "运行中" },
  drafts: { stage: 2, tab: "drafts", meta: "等待你选稿", title: "咖啡新品上市页", status: "waiting", statusText: "等待选择" },
  preview: { stage: 3, tab: "stage", meta: "已自动保存", title: "咖啡新品上市页", status: "done", statusText: "已完成" },
};

interface UiState {
  demoState: DemoState;
  tab: PanelTab;
  canvasMode: CanvasMode;
  /** 选中的草稿 id（null = 还没选） */
  picked: string | null;
  /** 画布当前预览的草稿 */
  previewDraft: string;
  frameIndex: number;
  playing: boolean;
  railCollapsed: boolean;
  title: string;

  /** 导出：idle → busy → done */
  exportPhase: "idle" | "busy" | "done";
  exportProgress: number;

  /** 浮层 */
  modalOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  pickerOpen: boolean;
  cwdGateOpen: boolean;
  /** 目录选择器 */
  workCwd: string;
  pickerPath: string;
  pickerCreateOpen: boolean;
  fs: Record<string, DemoFsNode>;

  /** 原始数据抽屉 */
  rawOpen: boolean;
  rawFile: string;

  /** 文件面板筛选 */
  fileFilter: string;

  /** 设置 › 常规 */
  enterSend: "enter" | "ctrl";
  expandThinking: boolean;
  cacheMissHint: boolean;
  powerShell: boolean;
  locale: "zh-CN" | "zh-TW" | "en";
  pushRegistered: boolean;

  projects: DemoProject[];
  toast: string | null;

  setDemoState: (next: DemoState) => void;
  setTab: (tab: PanelTab) => void;
  setCanvasMode: (mode: CanvasMode) => void;
  setPreviewDraft: (id: string) => void;
  pickDraft: (id: string) => void;
  setFrame: (index: number) => void;
  togglePlay: () => void;
  stopPlay: () => void;
  tickPlay: () => void;
  toggleRail: () => void;
  renameTitle: (title: string) => void;
  startExport: () => void;
  tickExport: () => void;
  finishExport: () => void;
  resetExport: () => void;
  openModal: () => void;
  closeModal: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTab) => void;
  openPicker: () => void;
  closePicker: () => void;
  navigatePicker: (path: string) => boolean;
  selectPicker: () => void;
  setPickerCreateOpen: (open: boolean) => void;
  createPickerDir: (name: string) => string;
  closeCwdGate: () => void;
  openCwdGate: () => void;
  toggleRaw: () => void;
  setRawFile: (name: string) => void;
  setFileFilter: (filter: string) => void;
  setEnterSend: (mode: "enter" | "ctrl") => void;
  toggleSwitch: (key: "expandThinking" | "cacheMissHint" | "powerShell") => void;
  setLocale: (locale: "zh-CN" | "zh-TW" | "en") => void;
  registerPush: () => void;
  archiveProject: (id: string) => void;
  activateProject: (id: string) => void;
  refreshProjects: () => void;
  showToast: (text: string) => void;
  /** 把输入框文案交给外部（Composer 用）：这里只放"待填入"的文本 */
  draftPrompt: string | null;
  setDraftPrompt: (text: string | null) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  demoState: "empty",
  tab: "stage",
  canvasMode: "page",
  picked: null,
  previewDraft: "a",
  frameIndex: 0,
  playing: false,
  railCollapsed: false,
  title: DEMO_STATE_CONFIG.empty.title,

  exportPhase: "idle",
  exportProgress: 0,

  modalOpen: false,
  settingsOpen: false,
  settingsTab: "general",
  pickerOpen: false,
  cwdGateOpen: false,
  workCwd: "/Users/wangruoxing/code/flying-free-projects",
  pickerPath: "/Users/wangruoxing/code/flying-free-projects",
  pickerCreateOpen: false,
  fs: demoFs,

  rawOpen: false,
  rawFile: "workflow-state.json",

  fileFilter: "all",

  enterSend: "enter",
  expandThinking: false,
  cacheMissHint: true,
  powerShell: false,
  locale: "zh-CN",
  pushRegistered: false,

  projects: demoProjects,
  toast: null,
  draftPrompt: null,

  setDemoState: (next) => {
    const config = DEMO_STATE_CONFIG[next];
    set((state) => ({
      demoState: next,
      tab: config.tab,
      title: config.title,
      playing: false,
      // 预览态跟随实际选中的方向；草稿对比态先展示推荐方向
      canvasMode: next === "preview" ? "page" : state.canvasMode,
      previewDraft: next === "drafts" ? state.picked ?? "a" : state.previewDraft,
      // 首屏还没有作品：画布回到空态占位
      frameIndex: next === "empty" ? 0 : state.frameIndex,
    }));
  },

  setTab: (tab) => set({ tab }),

  setCanvasMode: (mode) => set({ canvasMode: mode, playing: false }),

  setPreviewDraft: (id) => set({ previewDraft: id }),

  pickDraft: (id) => {
    set({ picked: id, previewDraft: id });
    get().showToast("已选择方向，可继续生成正式版");
  },

  setFrame: (index) => set({ frameIndex: Math.max(0, Math.min(FRAMES - 1, index)) }),

  togglePlay: () => {
    const { playing, frameIndex } = get();
    if (playing) {
      set({ playing: false });
      return;
    }
    set({ playing: true, frameIndex: frameIndex >= FRAMES - 1 ? 0 : frameIndex });
  },

  stopPlay: () => set({ playing: false }),

  tickPlay: () => {
    const { frameIndex, playing } = get();
    if (!playing) return;
    if (frameIndex >= FRAMES - 1) {
      set({ playing: false });
      return;
    }
    set({ frameIndex: frameIndex + 1 });
  },

  toggleRail: () => set((state) => ({ railCollapsed: !state.railCollapsed })),

  renameTitle: (title) =>
    set((state) => ({
      title,
      projects: state.projects.map((project, index) => (index === 0 ? { ...project, title } : project)),
    })),

  startExport: () => {
    if (get().exportPhase === "busy") return;
    set({ exportPhase: "busy", exportProgress: 0, tab: "stage" });
  },

  tickExport: () => {
    const { exportPhase, exportProgress } = get();
    if (exportPhase !== "busy") return;
    const next = Math.min(100, exportProgress + 4);
    if (next >= 100) {
      set({ exportPhase: "done", exportProgress: 100, canvasMode: "video", playing: false });
      get().showToast("导出完成 · index.mp4");
      return;
    }
    set({ exportProgress: next });
  },

  finishExport: () => set({ exportPhase: "done", exportProgress: 100, canvasMode: "video" }),

  resetExport: () => set({ exportPhase: "idle", exportProgress: 0, canvasMode: "page" }),

  openModal: () => set({ modalOpen: true }),

  closeModal: () => set({ modalOpen: false, playing: false }),

  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab ?? "general" }),

  closeSettings: () => set({ settingsOpen: false }),

  setSettingsTab: (tab) => set({ settingsTab: tab }),

  openPicker: () => set({ pickerOpen: true, pickerPath: get().workCwd, pickerCreateOpen: false }),

  closePicker: () => set({ pickerOpen: false, pickerCreateOpen: false }),

  navigatePicker: (path) => {
    if (!get().fs[path]) {
      get().showToast(`原型演示：找不到 ${shortPath(path)}`);
      return false;
    }
    set({ pickerPath: path });
    return true;
  },

  selectPicker: () => {
    const { pickerPath } = get();
    set({ workCwd: pickerPath, pickerOpen: false, cwdGateOpen: false });
    get().showToast(`工作目录已保存：${shortPath(pickerPath)}`);
  },

  setPickerCreateOpen: (open) => set({ pickerCreateOpen: open }),

  createPickerDir: (name) => {
    const { pickerPath, fs } = get();
    const created = pickerPath === "/" ? `/${name}` : `${pickerPath}/${name}`;
    const node = fs[pickerPath] ?? { parent: null, dirs: [] };
    const nextNode: DemoFsNode = {
      parent: pickerPath,
      dirs: [],
    };
    const dirs = node.dirs.some((dir) => dir.name === name)
      ? node.dirs
      : [...node.dirs, { name, note: "新建" }];
    set({
      fs: { ...fs, [created]: nextNode, [pickerPath]: { ...node, dirs } },
      pickerCreateOpen: false,
      pickerPath: created,
    });
    get().showToast(`已创建 ${name}`);
    return created;
  },

  closeCwdGate: () => set({ cwdGateOpen: false }),

  openCwdGate: () => set({ cwdGateOpen: true }),

  toggleRaw: () => set((state) => ({ rawOpen: !state.rawOpen })),

  setRawFile: (name) => set({ rawFile: name }),

  setFileFilter: (filter) => set({ fileFilter: filter }),

  setEnterSend: (mode) => set({ enterSend: mode }),

  toggleSwitch: (key) => {
    const next = !get()[key];
    set({ [key]: next } as Partial<UiState>);
    const label = { expandThinking: "默认展开思考块", cacheMissHint: "缓存未命中提示", powerShell: "PowerShell" }[key];
    get().showToast(`${label}：${next ? "已开启" : "已关闭"}`);
  },

  setLocale: (locale) => set({ locale }),

  registerPush: () => {
    set({ pushRegistered: true });
    get().showToast("推送已注册");
  },

  archiveProject: (id) => {
    set((state) => ({ projects: state.projects.filter((project) => project.id !== id) }));
    get().showToast("项目已归档");
  },

  activateProject: (id) => {
    set((state) => ({
      projects: state.projects.map((project) => ({
        ...project,
        active: project.id === id,
        running: project.id === id,
      })),
    }));
  },

  refreshProjects: () => get().showToast("项目列表已刷新"),

  showToast: (text) => {
    set({ toast: text });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 2200);
  },

  setDraftPrompt: (text) => set({ draftPrompt: text }),
}));

/** `/Users/<name>/…` → `~/…` */
export const shortPath = (path: string): string => path.replace(/^\/Users\/[^/]+/, "~");
