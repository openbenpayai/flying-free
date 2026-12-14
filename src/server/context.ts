/**
 * 路由共享的依赖与助手（`routes/*.ts` 只拿这个对象，不碰 `createApp` 的闭包）。
 *
 * 拆分 `app.ts` 的第一步：原来十几个助手挂在 `createApp` 的闭包里，路由挪出去也只是把闭包搬来搬去。
 * 这里把它们收成一个显式的 `RouteContext`——每个 `registerXxx(app, ctx)` 拿到的就是它需要的那一份。
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  FileCredentialStore,
  registerEndpointProvider,
  toModelInfo,
  type CustomEndpointConfig,
  type ModelInfo,
} from "../agent/models.ts";
import type { SkillIndex } from "../agent/skills/index.ts";
import type { Api, Model, MutableModels } from "../agent/types.ts";
import { preflight, type PreflightResult } from "../render/deps.ts";
import type { EndpointInfo } from "./api-types.ts";
import type { GuardOptions } from "./guard.ts";
import { createPreviewSecret, previewBaseOf } from "./preview.ts";
import { isProjectId, projectDirOf } from "./project.ts";
import { HttpError, type SessionRegistry, type SessionRegistryOptions } from "./registry.ts";
import { defaultAppKeysFile, maskSecret, SettingsStore, type AppSettings } from "./settings.ts";

export interface ServerConfig {
  /** 会话文件的根目录，默认 `~/.flying-free/projects` */
  projectsRoot?: string;
  /** 设置文件；默认 `~/.flying-free/settings.json` */
  settingsFile?: string;
  /** TTS / 联网搜索密钥文件；默认 `~/.flying-free/app-keys.json` */
  appKeysFile?: string;
  /** 测试用：换掉导出实现（默认 `render/export.ts` 的 `exportVideo`） */
  exportVideo?: typeof import("../render/export.ts").exportVideo;
  registry?: SessionRegistryOptions;
  keysFile?: string;
  skillsDir?: string;
  /** 启动时直接注入一个端点（环境变量 / 测试）；设置里同名端点会被它覆盖 */
  customEndpoint?: CustomEndpointConfig;
  /** 测试用：注入现成的 Models */
  models?: MutableModels;
  /** 测试用：注入凭据存储（默认读写 keys.json） */
  credentials?: FileCredentialStore;
  /** 请求守卫（Host 白名单 / Origin 校验 / 访问令牌）；默认只放 loopback，见 `guard.ts` */
  security?: GuardOptions;
}

export interface CreateAppOptions extends Omit<ServerConfig, "registry"> {
  registry: SessionRegistry;
  models: MutableModels;
  skills: SkillIndex;
  resolveModel: (provider?: string, modelId?: string) => Promise<Model<Api>>;
  /** 前端构建产物目录；默认 `web/dist`；`null` 表示不托管静态资源（测试用） */
  webDist?: string | null;
}

export interface RouteContext {
  options: CreateAppOptions;
  registry: SessionRegistry;
  models: MutableModels;
  skills: SkillIndex;
  resolveModel: (provider?: string, modelId?: string) => Promise<Model<Api>>;
  /** 会话文件的根目录 */
  projectsRoot: string;
  settingsStore: SettingsStore;
  /** LLM 端点的密钥（keys.json） */
  credentials: FileCredentialStore;
  /** TTS / 联网搜索密钥文件 */
  appKeysFile: string;
  /** 启动时探测一次的导出依赖（ffmpeg / ffprobe / Chrome） */
  renderDeps: PreflightResult;
  /** 启动时注入的端点（环境变量 / 测试）；设置里同 id 的端点不覆盖它 */
  injectedEndpoint: CustomEndpointConfig | undefined;
  /** 把设置里的端点列表同步进 models（每次读设置后调一次，保证 registry 与设置一致） */
  syncEndpoints: (settings: AppSettings) => void;
  /** 正在跑的项目 id（项目列表上的"运行中"标记） */
  runningProjects: () => Set<string>;
  /** 当前设置里的工作目录；没选过就 400（前端会引导先选） */
  requireWorkCwd: () => Promise<string>;
  /** 项目目录（按 id 解析并校验存在）；id 不合法 400、不存在 404 */
  requireProject: (projectId: string) => Promise<{ workCwd: string; projectDir: string }>;
  /** 可用模型：用户端点各出一个模型 */
  availableModels: () => Promise<ModelInfo[]>;
  /** 端点列表 + 每个端点的密钥状态（只回 `set` + 末四位） */
  endpointSummaries: (settings: AppSettings) => Promise<EndpointInfo[]>;
  /** 预览通道的进程密钥（见 `preview.ts`）；不落盘、不外传 */
  previewSecret: string;
  /** 某个项目的预览地址前缀：`/preview/<key>/<projectId>`（相对路径会继承它） */
  previewBase: (projectId: string) => string;
}

/**
 * 把设置里的端点列表同步进 models：新增 / 改动的重新注册，删掉的摘掉。
 *
 * 只动**自己注册过**的 provider（`owned`）：外部注入的 provider（测试的 faux、
 * 启动时的环境变量端点）一律不碰，免得同步设置时把别人的 provider 删掉。
 */
export const createEndpointSync = (models: MutableModels, keepId?: string) => {
  const owned = new Set<string>();
  return (settings: AppSettings): void => {
    const wanted = new Set(settings.endpoints.map((endpoint) => endpoint.id));
    for (const id of [...owned]) {
      if (wanted.has(id) || id === keepId) continue;
      models.deleteProvider(id);
      owned.delete(id);
    }
    for (const endpoint of settings.endpoints) {
      if (endpoint.id === keepId) continue;
      registerEndpointProvider(models, endpoint);
      owned.add(endpoint.id);
    }
  };
};

export const createRouteContext = (options: CreateAppOptions): RouteContext => {
  const { registry, models, skills } = options;
  const projectsRoot = options.projectsRoot ?? join(homedir(), ".flying-free", "projects");
  const settingsStore = new SettingsStore(options.settingsFile);
  const appKeysFile = options.appKeysFile ?? defaultAppKeysFile();
  const credentials = options.credentials ?? new FileCredentialStore(options.keysFile ?? join(homedir(), ".flying-free", "keys.json"));
  // 启动时自检一次导出依赖（结果按进程缓存）：缺了就让前端在引导页说清楚，而不是等点「导出成片」才失败
  const renderDeps = preflight();
  const injectedEndpoint = options.customEndpoint;
  const syncEndpoints = createEndpointSync(models, injectedEndpoint?.id);
  // 预览通道的密钥：跟着访问令牌走，没配令牌就用进程内随机值（key 仍然不可猜）
  const previewSecret = createPreviewSecret(options.security?.token);

  const runningProjects = (): Set<string> => {
    const ids = new Set<string>();
    for (const id of registry.ids()) {
      const session = registry.get(id);
      if (session?.isRunning) ids.add(session.projectId);
    }
    return ids;
  };

  const requireWorkCwd = async (): Promise<string> => {
    const settings = await settingsStore.read();
    if (!settings.workCwd) throw new HttpError(400, "还没有选择创作工作目录");
    return settings.workCwd;
  };

  const requireProject = async (projectId: string): Promise<{ workCwd: string; projectDir: string }> => {
    if (!isProjectId(projectId)) throw new HttpError(400, `项目 id 不合法：${projectId}`);
    const workCwd = await requireWorkCwd();
    const projectDir = projectDirOf(workCwd, projectId);
    if (!existsSync(projectDir)) throw new HttpError(404, `项目不存在：${projectId}`);
    return { workCwd, projectDir };
  };

  const availableModels = async (): Promise<ModelInfo[]> => {
    const available = await models.getAvailable();
    const names = new Map(models.getProviders().map((provider) => [provider.id, provider.name]));
    return available.map((model) => toModelInfo(model, names.get(model.provider) ?? model.provider));
  };

  const endpointSummaries = async (settings: AppSettings): Promise<EndpointInfo[]> =>
    Promise.all(
      settings.endpoints.map(async (endpoint) => {
        const credential = await credentials.read(endpoint.id);
        return { ...endpoint, key: maskSecret(credential?.type === "api_key" ? credential.key : undefined) };
      }),
    );

  return {
    options,
    registry,
    models,
    skills,
    resolveModel: options.resolveModel,
    projectsRoot,
    settingsStore,
    credentials,
    appKeysFile,
    renderDeps,
    injectedEndpoint,
    syncEndpoints,
    runningProjects,
    requireWorkCwd,
    requireProject,
    availableModels,
    endpointSummaries,
    previewSecret,
    previewBase: (projectId: string) => previewBaseOf(previewSecret, projectId),
  };
};
