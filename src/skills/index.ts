/**
 * 对外 Skill 的参考文档索引。
 *
 * `skills/flying-free/SKILL.md` 是唯一入口；专业能力按任务需要从
 * `skills/flying-free/references/*.md` 加载，不再有“选一个场景模板照着排版”的路径。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export interface Guide {
  /** 文档 id（overview = SKILL.md，其余 = references/<name>.md） */
  name: string;
  title: string;
  description: string;
  source: string;
  /** 正文内容 hash：变了就强制重读 */
  hash: string;
}

export interface GuideIndex {
  readonly dir: string;
  list(): readonly Guide[];
  get(name: string): Guide | undefined;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const summarize = (source: string): { title: string; description: string } => {
  const lines = source.split(/\r?\n/);
  let title = "";
  let description = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (title === "" && trimmed.startsWith("# ")) {
      title = trimmed.slice(2).trim();
      continue;
    }
    if (title !== "" && trimmed !== "" && !trimmed.startsWith("#") && !trimmed.startsWith("---")) {
      description = trimmed.length > 140 ? `${trimmed.slice(0, 137)}…` : trimmed;
      break;
    }
  }
  return { title: title || "Flying Free", description };
};

export const parseGuide = (source: string, name: string): Guide => {
  const match = FRONTMATTER.exec(source);
  const body = match ? source.slice(match[0].length) : source;
  const { title, description } = summarize(body);
  return {
    name,
    title,
    description,
    source,
    hash: createHash("sha256").update(body.trim()).digest("hex").slice(0, 8),
  };
};

/** Skill 目录：源码仓库与安装包里都在 `<packageRoot>/skills/flying-free`。 */
export const skillDirOf = (packageRoot: string): string => {
  const candidates = [join(packageRoot, "skills", "flying-free"), join(packageRoot, "dist", "skills", "flying-free")];
  return candidates.find((dir) => existsSync(dir)) ?? candidates[0] as string;
};

const guideCache = new Map<string, { stamp: string; guides: Guide[] }>();

/** 读取 SKILL.md 与 references/*.md；文件未变化时复用解析结果。 */
export const loadGuides = async (packageRoot: string): Promise<GuideIndex> => {
  const dir = skillDirOf(packageRoot);
  const referencesDir = join(dir, "references");
  const entries = await readdir(referencesDir, { withFileTypes: true }).catch(() => []);
  const referenceFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  const files: { name: string; file: string }[] = [
    { name: "overview", file: join(dir, "SKILL.md") },
    ...referenceFiles.map((file) => ({
      name: file.slice(0, -".md".length),
      file: join(referencesDir, file),
    })),
  ];
  const stamps = await Promise.all(
    files.map(async ({ file }) => {
      const info = await stat(file).catch(() => undefined);
      return info?.isFile() ? `${Math.round(info.mtimeMs)}:${info.size}` : "-";
    }),
  );
  const stamp = createHash("sha1").update(stamps.join("|")).digest("hex");
  let guides = guideCache.get(dir)?.stamp === stamp ? guideCache.get(dir)?.guides : undefined;
  if (!guides) {
    const loaded = await Promise.all(
      files.map(async ({ name, file }) => {
        const source = await readFile(file, "utf8").catch(() => undefined);
        return source === undefined ? undefined : parseGuide(source, name);
      }),
    );
    guides = loaded.filter((guide): guide is Guide => guide !== undefined);
    guideCache.set(dir, { stamp, guides });
  }
  const byName = new Map(guides.map((guide) => [guide.name, guide]));
  return {
    dir,
    list: () => guides,
    get: (name) => byName.get(name),
  };
};

export const readGuide = async (packageRoot: string, name: string): Promise<Guide | undefined> => {
  const index = await loadGuides(packageRoot);
  return index.get(name);
};
