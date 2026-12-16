/**
 * 创作台状态：项目 / 工作目录 / 模型 / 密钥。
 *
 * 分工（接后端之后）：
 * - `sessionStore` 管**会话链路**（SSE → reducer → 对话流）；
 * - `uiStore` 只管**纯界面状态**（页签、浮层、画布帧、播放、toast）；
 * - 这里管**后端给的数据**（项目列表、当前项目快照、设置、可用模型、密钥掩码），
 *   统一从 `/api/bootstrap` 首屏拉，之后按需单独刷新。
 *
 * 刷新时机：会话流推来 `project_changed`（agent 写了文件）、run 结束、标签页重新可见。
 */
import { create } from "zustand";
import { api, ApiError, type EndpointInput } from "./api.ts";
import type {
  AppSettings,
  DirListing,
  Drafts,
  EndpointInfo,
  MaskedAppKeys,
  ModelInfo,
  ProjectSnapshot,
  ProjectSummary,
  RenderDepsInfo,
  TemplateInfo,
  WorkflowActionBody,
} from "./protocol.ts";

export interface ToolInfo {
  name: string;
  label: string;
  description: string;
}

export interface StudioState {
  /** 首屏拉取中 */
  loading: boolean;
  error: string | null;

  settings: AppSettings | null;
  projects: ProjectSummary[];
  /** 当前项目快照（右侧四面板 + 画布的数据源） */
  project: ProjectSnapshot | null;
  models: ModelInfo[];
  /** 用户自己配的 LLM 端点（设置 › 模型），带密钥掩码 */
  endpoints: EndpointInfo[];
  appKeys: MaskedAppKeys | null;
  tools: ToolInfo[];
  /** 首屏模板库（由随包技能派生；后端没给就是空数组） */
  templates: TemplateInfo[];
  /** 导出依赖自检（ffmpeg / ffprobe / Chrome）；`null` = 还没拿到 bootstrap，不当作缺失 */
  render: RenderDepsInfo | null;

  /** 项目快照刷新中（不阻塞界面） */
  refreshing: boolean;

  /**
   * 草稿态：用户点了"新建项目"但还没输入内容。
   * 此时**不建任何文件夹**，进入空白编辑态；首次生成时才落盘建项目。
   */
  drafting: boolean;
  /**
   * 草稿态选中的模板（`null` = 不用模板，直接描述）。
   * 只在草稿态有意义：首次生成时随 `materializeProject` 落盘，之后由项目快照里的 `project.template` 接手。
   */
  pickedTemplate: TemplateInfo | null;

  bootstrap: () => Promise<void>;
  /** 刷新项目快照；`id` 省略时用当前项目（设置里的 projectId 可能是上一个项目） */
  refreshProject: (id?: string) => Promise<void>;
  refreshProjects: () => Promise<void>;
  setWorkCwd: (path: string) => Promise<void>;
  /** 进入草稿态：清空当前项目，但**不**创建文件夹（首次发送才建）。 */
  startNewProject: () => void;
  /** 草稿态选 / 取消模板（传 `null` 取消）。已有项目时不该调：模板只在建项目时绑定。 */
  pickTemplate: (template: TemplateInfo | null) => void;
  /** 首次生成时落盘建项目：用首条输入作标题，返回新项目 id。 */
  materializeProject: (title: string, template?: TemplateInfo | null) => Promise<string>;
  openProject: (id: string) => Promise<void>;
  renameProject: (id: string, title: string) => Promise<void>;
  archiveProject: (id: string) => Promise<void>;
  selectDraft: (selected: string) => Promise<void>;
  /** 阶段动作（确认需求 / 选定方向 / 再来一批）；成功后重拉项目快照，阶段条立刻跟上 */
  workflowAction: (sessionId: string, action: WorkflowActionBody) => Promise<void>;
  setDefaultModel: (provider: string, model: string) => Promise<void>;
  toggleTool: (name: string, on: boolean) => Promise<void>;
  /** 单次运行最大回合数（超过就停）；写服务端设置，对当前会话也立刻生效 */
  setMaxTurns: (limit: number) => Promise<void>;
  /** 设置 › 模型 改了端点之后重拉模型目录 */
  reloadModels: () => Promise<void>;
  createEndpoint: (input: EndpointInput) => Promise<EndpointInfo>;
  updateEndpoint: (id: string, input: EndpointInput) => Promise<EndpointInfo>;
  deleteEndpoint: (id: string) => Promise<void>;
  updateAppKeys: (patch: Record<string, unknown>) => Promise<void>;
  listDirs: (path?: string) => Promise<DirListing>;
  createDir: (path: string, name: string) => Promise<string>;
  /** 应用级提示 */
  toast: string | null;
  showToast: (text: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
/** 单飞：并发的 refreshProject 只发一次 */
let refreshing: Promise<void> | null = null;

const message = (error: unknown): string =>
  error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);

const initialState = {
  loading: true,
  error: null,
  settings: null,
  projects: [],
  project: null,
  models: [],
  endpoints: [],
  appKeys: null,
  tools: [],
  templates: [],
  render: null,
  refreshing: false,
  drafting: false,
  pickedTemplate: null,
  toast: null,
} satisfies Pick<
  StudioState,
  | "loading"
  | "error"
  | "settings"
  | "projects"
  | "project"
  | "models"
  | "endpoints"
  | "appKeys"
  | "tools"
  | "templates"
  | "render"
  | "refreshing"
  | "drafting"
  | "pickedTemplate"
  | "toast"
>;

export const useStudioStore = create<StudioState>((set, get) => ({
  ...initialState,

  bootstrap: async () => {
    set({ loading: true, error: null });
    try {
      const data = await api.bootstrap();
      set({
        settings: data.settings,
        projects: data.projects,
        project: data.project,
        models: data.models,
        endpoints: data.endpoints,
        appKeys: data.appKeys,
        tools: data.tools,
        // 后端没带 templates（旧版本 / 字段缺失）时当空数组，首屏退回纯文案引导
        templates: data.templates ?? [],
        render: data.render,
        loading: false,
      });
    } catch (error) {
      set({ error: message(error), loading: false });
    }
  },

  refreshProject: async (id) => {
    // 显式给 id：附件上传后要刷新**上传到的那个项目**，而不是设置里那个（可能是上一个项目）
    const target = id ?? get().project?.project.id ?? get().settings?.projectId;
    if (!target) return;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      set({ refreshing: true });
      try {
        const snapshot = await api.getProject(target);
        // 单飞期间用户可能已经切走：只接受还是当前项目的快照
        if (get().project?.project.id && get().project?.project.id !== target) return;
        set({ project: snapshot });
      } catch {
        // 项目被删 / 目录不在了：保持上一次的数据，界面不至于闪空
      } finally {
        set({ refreshing: false });
        refreshing = null;
      }
    })();
    return refreshing;
  },

  refreshProjects: async () => {
    try {
      const { projects } = await api.listProjects();
      set({ projects });
    } catch (error) {
      get().showToast(message(error));
    }
  },

  setWorkCwd: async (path) => {
    const settings = await api.patchSettings({ workCwd: path, projectId: null });
    // 换目录后没有当前项目：就是草稿态（首次生成才建项目），首屏模板库重新可用
    set({ settings, projects: [], project: null, drafting: true, pickedTemplate: null });
    const { projects } = await api.listProjects();
    set({ projects });
  },

  startNewProject: () => {
    // 只切界面：不建文件夹、不建会话。真正的项目在首次生成时（materializeProject）才落盘。
    set({ project: null, drafting: true, pickedTemplate: null });
  },

  pickTemplate: (template) => set({ pickedTemplate: template }),

  materializeProject: async (title, template) => {
    const picked = template ?? null;
    const created = await api.createProject({
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(picked ? { template: picked.id, canvas: picked.canvas } : {}),
    });
    const [settings, { projects }, snapshot] = await Promise.all([
      api.getSettings(),
      api.listProjects(),
      // 立刻拉项目快照：中栏标题 / 状态要马上从「未命名项目」变成真项目，不等会话事件
      api.getProject(created.id),
    ]);
    set({ settings, projects, project: snapshot, drafting: false, pickedTemplate: null });
    return created.id;
  },

  openProject: async (id) => {
    const snapshot = await api.getProject(id);
    const settings = await api.patchSettings({ projectId: id });
    set({ project: snapshot, settings, drafting: false, pickedTemplate: null });
  },

  renameProject: async (id, title) => {
    const next = await api.patchProject(id, { title });
    set((state) => ({
      projects: state.projects.map((project) =>
        project.id === id ? { ...project, title: next.title ?? project.title } : project,
      ),
      project:
        state.project?.project.id === id
          ? { ...state.project, project: { ...state.project.project, title: next.title ?? state.project.project.title } }
          : state.project,
    }));
  },

  archiveProject: async (id) => {
    await api.patchProject(id, { archived: true });
    set((state) => ({
      projects: state.projects.filter((project) => project.id !== id),
      project: state.project?.project.id === id ? null : state.project,
      settings: state.project?.project.id === id && state.settings ? { ...state.settings, projectId: null } : state.settings,
    }));
    get().showToast("项目已归档");
  },

  selectDraft: async (selected) => {
    const id = get().project?.project.id;
    if (!id) return;
    const { drafts } = await api.selectDraft(id, selected);
    set((state) => (state.project ? { project: { ...state.project, drafts: drafts as Drafts } } : state));
  },

  workflowAction: async (sessionId, action) => {
    await api.workflowAction(sessionId, action);
    await get().refreshProject();
  },

  setDefaultModel: async (provider, model) => {
    const settings = await api.patchSettings({ defaultModel: { provider, model } });
    set({ settings });
  },

  toggleTool: async (name, on) => {
    const current = get().settings?.disabledTools ?? [];
    const disabledTools = on ? current.filter((item) => item !== name) : [...new Set([...current, name])];
    const settings = await api.patchSettings({ disabledTools });
    set({ settings });
  },

  setMaxTurns: async (limit) => {
    const settings = await api.patchSettings({ maxTurns: limit });
    set({ settings });
  },

  reloadModels: async () => {
    try {
      const [{ models }, { endpoints }] = await Promise.all([api.listModels(), api.listEndpoints()]);
      set({ models, endpoints });
    } catch (error) {
      get().showToast(message(error));
    }
  },

  createEndpoint: async (input) => {
    const { endpoint } = await api.createEndpoint(input);
    await get().reloadModels();
    return endpoint;
  },

  updateEndpoint: async (id, input) => {
    const { endpoint } = await api.updateEndpoint(id, input);
    await get().reloadModels();
    return endpoint;
  },

  deleteEndpoint: async (id) => {
    const settings = await api.deleteEndpoint(id);
    set({ settings });
    await get().reloadModels();
  },

  updateAppKeys: async (patch) => {
    const appKeys = await api.updateAppKeys(patch);
    set({ appKeys });
  },

  listDirs: (path) => api.listDirs(path),

  createDir: async (path, name) => {
    const created = await api.createDir(path, name);
    return created.path;
  },

  showToast: (text) => {
    set({ toast: text });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 2200);
  },
}));
