/**
 * 纯界面状态：右侧页签、画布、浮层、设置偏好。
 *
 * 这里**不放后端数据**：项目 / 设置 / 模型 / 密钥在 `studioStore`，会话在 `sessionStore`。
 * 三个 store 不互相 import，靠组件组合；只有"偏好"这类只属于本机的开关留在这里（写 localStorage）。
 */
import { create } from "zustand";
import type { PanelTab } from "./protocol.ts";

export type CanvasMode = "page" | "video";
export type SettingsTab = "general" | "models" | "agents" | "keys";

/** 画布预览的来源：成品 / 某个草稿。 */
export interface CanvasTarget {
  kind: "page" | "video" | "draft";
  /** draft 时是草稿 id */
  draftId?: string;
  /** 相对项目根的路径 */
  path: string;
}

/** 导出卡状态：后端没有导出能力，按钮只说明现状（见 ExportBar）。 */
export type ExportPhase = "idle" | "done";

const PREF_KEY = "studio:prefs";

interface Prefs {
  enterSend: "enter" | "ctrl";
  expandThinking: boolean;
  cacheMissHint: boolean;
  powerShell: boolean;
  locale: "zh-CN" | "zh-TW" | "en";
}

const defaultPrefs = (): Prefs => ({
  enterSend: "enter",
  expandThinking: false,
  cacheMissHint: true,
  powerShell: false,
  locale: "zh-CN",
});

const readPrefs = (): Prefs => {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (!raw) return defaultPrefs();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return defaultPrefs();
    const record = parsed as Partial<Prefs>;
    return {
      enterSend: record.enterSend === "ctrl" ? "ctrl" : "enter",
      expandThinking: record.expandThinking === true,
      cacheMissHint: record.cacheMissHint !== false,
      powerShell: record.powerShell === true,
      locale: record.locale === "zh-TW" || record.locale === "en" ? record.locale : "zh-CN",
    };
  } catch {
    return defaultPrefs();
  }
};

const writePrefs = (prefs: Prefs): void => {
  try {
    window.localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    // 存储不可用：只在本次会话内生效
  }
};

interface UiState extends Prefs {
  tab: PanelTab;
  canvasMode: CanvasMode;
  /** 画布当前预览哪一份（null = 还没产出） */
  canvas: CanvasTarget | null;
  /** 选中的草稿 id（null = 还没选） */
  picked: string | null;
  frameIndex: number;
  playing: boolean;
  railCollapsed: boolean;

  /** 导出：后端未接入，只有 idle / done 两个态 */
  exportPhase: ExportPhase;

  /** 浮层 */
  modalOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  pickerOpen: boolean;
  cwdGateOpen: boolean;
  /** 目录选择器当前浏览的路径 */
  pickerPath: string;
  pickerCreateOpen: boolean;

  /** 原始数据抽屉 */
  rawOpen: boolean;
  rawFile: string;

  /** 文件面板筛选 */
  fileFilter: string;

  pushRegistered: boolean;
  toast: string | null;

  setTab: (tab: PanelTab) => void;
  setCanvasMode: (mode: CanvasMode) => void;
  setCanvas: (target: CanvasTarget | null) => void;
  pickDraft: (id: string | null) => void;
  setFrame: (index: number) => void;
  togglePlay: () => void;
  stopPlay: () => void;
  tickPlay: () => void;
  toggleRail: () => void;
  finishExport: () => void;
  resetExport: () => void;
  openModal: () => void;
  closeModal: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTab) => void;
  openPicker: (path?: string) => void;
  closePicker: () => void;
  setPickerPath: (path: string) => void;
  setPickerCreateOpen: (open: boolean) => void;
  closeCwdGate: () => void;
  openCwdGate: () => void;
  toggleRaw: () => void;
  setRawFile: (name: string) => void;
  setFileFilter: (filter: string) => void;
  setEnterSend: (mode: "enter" | "ctrl") => void;
  toggleSwitch: (key: "expandThinking" | "cacheMissHint" | "powerShell") => void;
  setLocale: (locale: "zh-CN" | "zh-TW" | "en") => void;
  registerPush: () => void;
  showToast: (text: string) => void;
  /** 把输入框文案交给外部（Composer 用）：这里只放"待填入"的文本 */
  draftPrompt: string | null;
  setDraftPrompt: (text: string | null) => void;
  /**
   * 模板卡填入的示例需求（Composer 用）。与 `draftPrompt` 分开是因为语义不同：
   * 这里是**替换**输入框里的模板文案（连点两张卡不会叠成两段），用户自己写的描述不动。
   */
  templatePrompt: { id: string; text: string } | null;
  setTemplatePrompt: (prompt: { id: string; text: string } | null) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  ...readPrefs(),
  tab: "stage",
  canvasMode: "page",
  canvas: null,
  picked: null,
  frameIndex: 0,
  playing: false,
  railCollapsed: false,

  exportPhase: "idle",

  modalOpen: false,
  settingsOpen: false,
  settingsTab: "general",
  pickerOpen: false,
  cwdGateOpen: false,
  pickerPath: "",
  pickerCreateOpen: false,

  rawOpen: false,
  rawFile: "workflow-state.json",

  fileFilter: "all",

  pushRegistered: false,
  toast: null,
  draftPrompt: null,
  templatePrompt: null,

  setTab: (tab) => set({ tab }),

  setCanvasMode: (mode) => set({ canvasMode: mode, playing: false }),

  setCanvas: (target) => set({ canvas: target, playing: false, frameIndex: 0 }),

  pickDraft: (id) => {
    set({ picked: id });
    get().showToast(id === null ? "已取消选择" : "已选择方向，可继续生成正式版");
  },

  setFrame: (index) => set({ frameIndex: Math.max(0, index) }),

  togglePlay: () => {
    const { playing, frameIndex } = get();
    set({ playing: !playing, frameIndex: playing ? frameIndex : 0 });
  },

  stopPlay: () => set({ playing: false }),

  tickPlay: () => {
    const { frameIndex, playing } = get();
    if (!playing) return;
    set({ frameIndex: frameIndex + 1 });
  },

  toggleRail: () => set((state) => ({ railCollapsed: !state.railCollapsed })),

  finishExport: () => set({ exportPhase: "done" }),

  resetExport: () => set({ exportPhase: "idle", canvasMode: "page" }),

  openModal: () => set({ modalOpen: true }),

  closeModal: () => set({ modalOpen: false, playing: false }),

  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab ?? "general" }),

  closeSettings: () => set({ settingsOpen: false }),

  setSettingsTab: (tab) => set({ settingsTab: tab }),

  openPicker: (path) =>
    set((state) => ({ pickerOpen: true, pickerPath: path ?? state.pickerPath, pickerCreateOpen: false })),

  closePicker: () => set({ pickerOpen: false, pickerCreateOpen: false }),

  setPickerPath: (path) => set({ pickerPath: path }),

  setPickerCreateOpen: (open) => set({ pickerCreateOpen: open }),

  closeCwdGate: () => set({ cwdGateOpen: false }),

  openCwdGate: () => set({ cwdGateOpen: true }),

  toggleRaw: () => set((state) => ({ rawOpen: !state.rawOpen })),

  setRawFile: (name) => set({ rawFile: name }),

  setFileFilter: (filter) => set({ fileFilter: filter }),

  setEnterSend: (mode) => {
    set({ enterSend: mode });
    persist(get());
  },

  toggleSwitch: (key) => {
    const next = !get()[key];
    set({ [key]: next } as Partial<UiState>);
    persist(get());
    const label = { expandThinking: "默认展开思考块", cacheMissHint: "缓存未命中提示", powerShell: "PowerShell" }[key];
    get().showToast(`${label}：${next ? "已开启" : "已关闭"}`);
  },

  setLocale: (locale) => {
    set({ locale });
    persist(get());
  },

  registerPush: () => {
    set({ pushRegistered: true });
    get().showToast("推送已注册");
  },

  showToast: (text) => {
    set({ toast: text });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 2200);
  },

  setDraftPrompt: (text) => set({ draftPrompt: text }),

  setTemplatePrompt: (prompt) => set({ templatePrompt: prompt }),
}));

const persist = (state: UiState): void => {
  writePrefs({
    enterSend: state.enterSend,
    expandThinking: state.expandThinking,
    cacheMissHint: state.cacheMissHint,
    powerShell: state.powerShell,
    locale: state.locale,
  });
};

/** `/Users/<name>/…` → `~/…` */
export const shortPath = (path: string | null | undefined): string =>
  (path ?? "").replace(/^\/Users\/[^/]+/, "~");
