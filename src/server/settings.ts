/**
 * 全局设置：`~/.flying-free/settings.json`（不含任何密钥）。
 *
 * 密钥分两处存，都不在这个文件里：
 * - LLM 端点的 API Key → `keys.json`（pi-ai 的 CredentialStore，按端点 id 一份）；
 * - TTS / 联网搜索的 key → `app-keys.json`（0600）。
 *
 * 读不到 / 坏掉一律退回默认值，绝不让服务起不来。
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_MAX_TURNS } from "../agent/kernel.ts";
import { isLlmProtocol, type LlmEndpointConfig, type LlmEndpointModel } from "../agent/models.ts";

export const defaultSettingsFile = (): string => join(homedir(), ".flying-free", "settings.json");
export const defaultAppKeysFile = (): string => join(homedir(), ".flying-free", "app-keys.json");

/** 旧版单端点在 keys.json 里的 provider id；迁移成列表后不再使用。 */
export const LEGACY_CUSTOM_PROVIDER_ID = "custom";

export interface ModelRef {
  provider: string;
  model: string;
}

export interface AppSettings {
  /** 创作工作目录：每个项目是它下面的一个文件夹。未设置时为 null（前端引导用户先选）。 */
  workCwd: string | null;
  /** 当前打开的项目 id */
  projectId: string | null;
  /** 新会话默认模型；null = 用第一个可用模型 */
  defaultModel: ModelRef | null;
  /** 新会话停用的工具名 */
  disabledTools: string[];
  /** 单次运行的最大回合数（超过就停；默认 60，可设 1–500） */
  maxTurns: number;
  /** 用户自己配的 LLM 端点（设置 › 模型）；apiKey 在 keys.json 里 */
  endpoints: LlmEndpointConfig[];
}

export const MIN_MAX_TURNS = 1;
export const MAX_MAX_TURNS = 500;

/** 最大回合数：只认 1–500 的整数；不合法返回 undefined。 */
export const parseMaxTurns = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= MIN_MAX_TURNS && value <= MAX_MAX_TURNS
    ? value
    : undefined;

export const defaultSettings = (): AppSettings => ({
  workCwd: null,
  projectId: null,
  defaultModel: null,
  disabledTools: [],
  maxTurns: DEFAULT_MAX_TURNS,
  endpoints: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const num = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;

/** 端点 id 只允许 `[a-z0-9-]`：它同时是 keys.json 的键与 URL 片段。 */
export const isEndpointId = (value: string): boolean => /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

/** 把任意名字压成合法端点 id（`DeepSeek 官方` → `deepseek`）；压不出就用 `llm`。 */
export const slugEndpointId = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "") || "llm";

/** 在已有 id 里找一个没被占用的：冲突就加 `-2`、`-3`…… */
export const nextEndpointId = (wanted: string, taken: Iterable<string>): string => {
  const used = new Set(taken);
  const base = slugEndpointId(wanted);
  if (!used.has(base)) return base;
  for (let index = 2; index < 1000; index++) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
};

/**
 * 端点模型列表：新结构 `models: [{ id, name? }]`；旧版单模型字段 `modelId` / `modelName` 读时归一成单元素列表。
 * 同一 id 只留一条。
 */
const parseEndpointModels = (value: Record<string, unknown>): LlmEndpointModel[] => {
  const list: LlmEndpointModel[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined, name?: string): void => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    list.push({ id, ...(name === undefined ? {} : { name }) });
  };
  if (Array.isArray(value.models)) {
    for (const item of value.models) {
      if (typeof item === "string") add(str(item));
      else if (isRecord(item)) add(str(item.id), str(item.name));
    }
  }
  if (list.length === 0) add(str(value.modelId), str(value.modelName));
  return list;
};

const parseEndpoint = (value: unknown): LlmEndpointConfig | null => {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  const baseUrl = str(value.baseUrl);
  const models = parseEndpointModels(value);
  if (!id || !isEndpointId(id) || !baseUrl || models.length === 0) return null;
  return {
    id,
    baseUrl,
    protocol: isLlmProtocol(value.protocol) ? value.protocol : "openai-completions",
    models,
    contextWindow: num(value.contextWindow, 128_000),
    maxTokens: num(value.maxTokens, 8192),
    reasoning: value.reasoning === true,
  };
};

const parseSettings = (parsed: unknown): AppSettings => {
  if (!isRecord(parsed)) return defaultSettings();
  const model = isRecord(parsed.defaultModel) ? parsed.defaultModel : undefined;
  // 旧版的单个 customEndpoint 迁移成列表里的第一项
  const legacy = parseEndpoint({ id: LEGACY_CUSTOM_PROVIDER_ID, ...(isRecord(parsed.customEndpoint) ? parsed.customEndpoint : {}) });
  const endpoints = (Array.isArray(parsed.endpoints) ? parsed.endpoints : [])
    .map(parseEndpoint)
    .filter((item): item is LlmEndpointConfig => item !== null);
  if (legacy && !endpoints.some((item) => item.id === legacy.id)) endpoints.unshift(legacy);
  return {
    workCwd: str(parsed.workCwd) ?? null,
    projectId: str(parsed.projectId) ?? null,
    defaultModel:
      model && str(model.provider) && str(model.model)
        ? { provider: str(model.provider) as string, model: str(model.model) as string }
        : null,
    disabledTools: Array.isArray(parsed.disabledTools)
      ? parsed.disabledTools.filter((item): item is string => typeof item === "string")
      : [],
    maxTurns: parseMaxTurns(parsed.maxTurns) ?? DEFAULT_MAX_TURNS,
    endpoints,
  };
};

export const readSettings = async (file = defaultSettingsFile()): Promise<AppSettings> => {
  try {
    return parseSettings(JSON.parse(await readFile(file, "utf8")) as unknown);
  } catch {
    return defaultSettings();
  }
};

const writePrivate = async (file: string, value: unknown): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
  await chmod(file, 0o600).catch(() => undefined);
};

/** 合并写入；`null` 清除对应字段。串行化，避免并发写互相覆盖。 */
export class SettingsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  constructor(file = defaultSettingsFile()) {
    this.file = file;
  }

  read(): Promise<AppSettings> {
    return readSettings(this.file);
  }

  update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const task = async (): Promise<AppSettings> => {
      const current = await this.read();
      const next: AppSettings = { ...current, ...patch };
      await writePrivate(this.file, next);
      return next;
    };
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/* ───────── TTS / 联网搜索的 key ───────── */

export interface AppKeys {
  ttsKey?: string;
  ttsUrl?: string;
  webSearchKey?: string;
  webSearchUrl?: string;
}

const APP_KEY_FIELDS = ["ttsKey", "ttsUrl", "webSearchKey", "webSearchUrl"] as const;
type AppKeyField = (typeof APP_KEY_FIELDS)[number];

export const readAppKeys = async (file = defaultAppKeysFile()): Promise<AppKeys> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const keys: AppKeys = {};
  for (const field of APP_KEY_FIELDS) {
    const value = str(parsed[field]);
    if (value) keys[field] = value;
  }
  return keys;
};

/** 合并写入：字段给空串 / null 即清除，不给的字段保持不动。 */
export const updateAppKeys = async (
  patch: Partial<Record<AppKeyField, unknown>>,
  file = defaultAppKeysFile(),
): Promise<AppKeys> => {
  const current = (await readAppKeys(file)) as Record<AppKeyField, string | undefined>;
  for (const field of APP_KEY_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
      delete current[field];
    } else if (typeof value === "string") {
      current[field] = value.trim();
    }
  }
  await writePrivate(file, current);
  return readAppKeys(file);
};

export interface MaskedSecret {
  set: boolean;
  /** 只给末四位，绝不回传完整密钥 */
  hint?: string;
}

export interface MaskedAppKeys {
  ttsKey: MaskedSecret;
  ttsUrl: string;
  webSearchKey: MaskedSecret;
  webSearchUrl: string;
}

const mask = (value: string | undefined): MaskedSecret =>
  value ? { set: true, hint: value.length > 4 ? value.slice(-4) : "····" } : { set: false };

export const maskAppKeys = (keys: AppKeys): MaskedAppKeys => ({
  ttsKey: mask(keys.ttsKey),
  ttsUrl: keys.ttsUrl ?? "",
  webSearchKey: mask(keys.webSearchKey),
  webSearchUrl: keys.webSearchUrl ?? "",
});

/** 凭据的掩码视图：同样只给末四位。 */
export const maskSecret = (value: string | undefined): MaskedSecret => mask(value);
