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
}

export interface SkillIndex {
  readonly dir: string;
  list(): readonly Skill[];
  get(name: string): Skill | undefined;
  renderIndex(): string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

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
  return { name, description, body, hash: createHash("sha256").update(body).digest("hex").slice(0, 8) };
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
  return {
    dir,
    list: () => skills,
    get: (name) => byName.get(name),
    renderIndex: () =>
      skills.length === 0
        ? ""
        : skills.map((skill) => `- ${skill.name}：${skill.description}`).join("\n"),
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
