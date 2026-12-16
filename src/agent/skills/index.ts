/**
 * skill：判断的载体。按知识领域切、绑工具、按需加载（skill-design-v0 §3–§5）。
 * v1 不支持 reference 文件；正文里不写可执行内容。
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentMessage } from "../types.ts";

export interface Skill {
  name: string;
  /** 直接进系统提示词的技能索引，必须写"什么时候读我" */
  description: string;
  body: string;
  /** 正文内容 hash：变了就强制重读 */
  hash: string;
  /** frontmatter 里的其余字段（模板的 title / prompt / canvas 等）；只给界面与装配读，不进模型 */
  meta: Readonly<Record<string, string>>;
}

/**
 * 首屏模板库里的一张卡片（`skills/<id>/SKILL.md` 的 frontmatter 派生）。
 *
 * 模板**就是技能**：正文给模型读（版式、节奏、常见坑），frontmatter 给界面读（标题、预填提示词、默认画幅）。
 * 两者同源，改一处两边一起变，不会出现"界面上叫 A、模型读到的是 B"。
 */
export interface TemplateInfo {
  /** 模板 id = 技能名（`read_skill` 用它读正文） */
  id: string;
  title: string;
  summary: string;
  /** 创作场景（教学 / 科研 / 数据 / 商业 / 营销 / 创意 / 生活 …）：首屏按它发现模板 */
  category: string;
  icon: "spark" | "image" | "play" | "code";
  /** 点模板时预填进输入框的示例需求 */
  prompt: string;
  /** 默认画幅（`16:9` / `9:16` / `1:1` / `4:5`）；由服务端用 `isCanvas` 校验 */
  canvas: string;
  /** 建议时长（毫秒）；页面没写 `data-duration-ms` 时按它写 */
  durationMs?: number;
  /** 篇幅分组：`short` 短视频（单屏 5–10 秒）/ `long` 长视频（多幕 30–60 秒） */
  length: "short" | "long";
  /**
   * 领域技能 id（education / research / business …）：负责专业知识与创作规范。
   * 和表现形式解耦，可自由组合；没写表示不绑定领域规范。
   */
  domain?: string;
  /** 表现形式（explainer / interactive / dataviz / presentation / poster / story / landing …） */
  format: string;
  /** 场景 / 主题标签，给界面检索与展示用（不进模型） */
  tags: string[];
}

export interface SkillIndex {
  readonly dir: string;
  list(): readonly Skill[];
  get(name: string): Skill | undefined;
  renderIndex(): string;
  /** 首屏模板库（没有模板时返回空数组）；由 `template: true` 的技能派生 */
  templates(): readonly TemplateInfo[];
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** frontmatter 里的数值字段：只认正整数，脏值当没有。 */
const positiveInt = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const TEMPLATE_ICONS = new Set(["spark", "image", "play", "code"]);

const TEMPLATE_LENGTHS = new Set(["short", "long"]);

/** 场景的固定展示顺序；不在表里的场景排在后面（保持接口返回顺序稳定）。 */
export const SCENE_ORDER = ["教学", "科研", "数据", "商业", "营销", "创意", "生活"] as const;

const sceneRank = (category: string): number => {
  const index = (SCENE_ORDER as readonly string[]).indexOf(category);
  return index === -1 ? SCENE_ORDER.length : index;
};

const parseTags = (value: string | undefined): string[] => {
  if (!value) return [];
  return [...new Set(value.split(/[,，、]/).map((item) => item.trim()).filter(Boolean))];
};

/** frontmatter 没写 `length` 时的兜底阈值：建议时长达到 15 秒算长视频，其余算短视频。 */
const LONG_VIDEO_MIN_MS = 15_000;

const lengthOf = (value: string | undefined, durationMs: number | undefined): TemplateInfo["length"] => {
  if (value !== undefined && TEMPLATE_LENGTHS.has(value)) return value as TemplateInfo["length"];
  return durationMs !== undefined && durationMs >= LONG_VIDEO_MIN_MS ? "long" : "short";
};

export const parseSkill = (source: string, fallbackName: string): Skill | undefined => {
  const match = FRONTMATTER.exec(source);
  if (!match) return undefined;
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  const name = fields.get("name") || fallbackName;
  const description = fields.get("description");
  if (!description) return undefined;
  const body = source.slice(match[0].length).trim();
  const meta: Record<string, string> = {};
  for (const [key, value] of fields) {
    if (key !== "name" && key !== "description") meta[key] = value;
  }
  return { name, description, body, hash: createHash("sha256").update(body).digest("hex").slice(0, 8), meta };
};

/**
 * 技能 → 模板卡片。**只有带齐 title / prompt / canvas 的技能才算模板**：
 * 缺字段的技能照常进技能索引（模型自己判断什么时候读），只是不出现在首屏模板库里。
 */
export const templateOf = (skill: Skill): TemplateInfo | undefined => {
  if (skill.meta.template !== "true") return undefined;
  const { title, summary, prompt, canvas } = skill.meta;
  if (!title || !prompt || !canvas) return undefined;
  const icon = skill.meta.icon;
  const durationMs = positiveInt(skill.meta["duration-ms"]);
  const domain = skill.meta.domain?.trim();
  const format = skill.meta.format?.trim();
  return {
    id: skill.name,
    title,
    summary: summary ?? title,
    category: skill.meta.category?.trim() || "通用",
    icon: icon !== undefined && TEMPLATE_ICONS.has(icon) ? (icon as TemplateInfo["icon"]) : "spark",
    prompt,
    canvas,
    ...(durationMs === undefined ? {} : { durationMs }),
    length: lengthOf(skill.meta.length, durationMs),
    ...(domain ? { domain } : {}),
    format: format || "explainer",
    tags: parseTags(skill.meta.tags),
  };
};

/** 扫描 `<dir>` 下每个子目录里的 `SKILL.md`。目录不存在时返回空索引（还没有技能不是错误）。 */
export const loadSkills = async (dir: string): Promise<SkillIndex> => {
  const skills: Skill[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const source = await readFile(join(dir, entry.name, "SKILL.md"), "utf8");
      const skill = parseSkill(source, entry.name);
      if (skill) skills.push(skill);
    } catch {
      // 没有 SKILL.md 的目录跳过
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  // 首屏按场景排序（教学 → 科研 → 数据 → 商业 → 营销 → 创意 → 生活 → 其他），场景内保持 id 字母序
  const templates = skills
    .map(templateOf)
    .filter((item): item is TemplateInfo => item !== undefined)
    .sort((a, b) => {
      const rank = sceneRank(a.category) - sceneRank(b.category);
      if (rank !== 0) return rank;
      return a.category.localeCompare(b.category) || a.id.localeCompare(b.id);
    });
  return {
    dir,
    list: () => skills,
    get: (name) => byName.get(name),
    renderIndex: () =>
      skills.length === 0
        ? ""
        : skills.map((skill) => `- ${skill.name}：${skill.description}`).join("\n"),
    templates: () => templates,
  };
};

export const skillTag = (skill: Skill): string =>
  `<skill name="${skill.name}" hash="${skill.hash}">\n${skill.body}\n</skill>`;

/**
 * "读过"的判定以模型看得到的为准：扫描视图里有没有同名同 hash 的 `<skill>` 标记。
 * 压缩把正文摘掉之后标记也没了 → 下次调用工具时自动重新注入（skill-design-v0 §5.2）。
 */
export const viewHasSkill = (messages: readonly AgentMessage[], name: string, hash: string): boolean => {
  const marker = `<skill name="${name}" hash="${hash}"`;
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    for (const block of message.content) {
      if (block.type === "text" && block.text.includes(marker)) return true;
    }
  }
  return false;
};
