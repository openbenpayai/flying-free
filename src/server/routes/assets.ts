/**
 * 附件上传（`/api/studio/assets`）。
 *
 * 把附件存进当前项目的 `assets/`。multipart/form-data，字段 `files`（可多个），可选 `projectId`
 * （省略用设置里的当前项目）。先整体校验再落盘：中途失败不会留下半截文件。
 *
 * 返回的 `url` 走 `/api/projects/:id/raw/*`，前端可以直接预览 / 下载；agent 也能用
 * `list_dir` / `read_file` 看到它们。
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import { resolveInside } from "../../agent/tools/path-guard.ts";
import type { UploadedAsset } from "../api-types.ts";
import type { RouteContext } from "../context.ts";
import { errorResponse, json } from "../http.ts";
import { contentTypeOf } from "../project.ts";
import { HttpError } from "../registry.ts";

/** 附件落在项目目录下的 `assets/`：agent 能 list_dir / read_file，前端能直接预览与下载。 */
const ASSETS_DIR = "assets";
const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** 只收创作台用得上的类型：图片 / 音频 / 视频 / 文本类 / PDF。 */
const UPLOAD_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "svg", "avif",
  "mp3", "wav", "m4a",
  "mp4", "webm", "mov",
  "txt", "md", "markdown", "json", "csv", "yml", "yaml", "html", "htm", "css", "js", "ts",
  "pdf",
]);

/** multipart 里的一个文件（结构化收窄，不依赖运行时是否真有全局 File）。 */
interface UploadedFile {
  name: string;
  type: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

const isUploadedFile = (value: unknown): value is UploadedFile =>
  typeof value === "object" && value !== null
  && typeof (value as UploadedFile).arrayBuffer === "function"
  && typeof (value as UploadedFile).size === "number";

/**
 * 文件名清洗：丢掉目录部分与前导点，只留字母 / 数字 / 中文 / `.` `-` `_`。
 * 扩展名单独保留，主体超长时只截主体。
 */
const safeAssetName = (raw: string): string => {
  const base = (raw.split(/[\\/]/).pop() ?? "").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^\.+/, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return base.slice(0, 120);
  return `${base.slice(0, dot).slice(0, 100)}${base.slice(dot)}`;
};

/** 同名不覆盖：依次试 `name`、`name-1`、`name-2`…；返回项目内绝对路径（经路径守卫）。 */
const uniqueAssetPath = async (projectDir: string, name: string): Promise<{ name: string; absolute: string }> => {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let index = 0; index < 500; index += 1) {
    const candidate = index === 0 ? name : `${stem}-${index}${ext}`;
    const absolute = await resolveInside(projectDir, `${ASSETS_DIR}/${candidate}`);
    if (!existsSync(absolute)) return { name: candidate, absolute };
  }
  throw new HttpError(409, `同名文件太多，换个名字再试：${name}`);
};

export const registerAssets = (app: Hono, ctx: RouteContext): void => {
  const { settingsStore, requireProject } = ctx;

  app.post("/api/studio/assets", async (c) => {
    try {
      if (!(c.req.header("content-type") ?? "").includes("multipart/form-data")) {
        throw new HttpError(400, "请用 multipart/form-data 上传");
      }
      // all: true —— 同名字段重复出现时收成数组（Hono 默认只留最后一个）
      const body = await c.req.parseBody({ all: true });
      const wanted = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : undefined;
      const projectId = wanted ?? (await settingsStore.read()).projectId;
      if (!projectId) throw new HttpError(400, "还没有选择项目");
      const { projectDir } = await requireProject(projectId);

      const raw = body.files ?? body["files[]"] ?? body.file ?? body["file[]"];
      const list: unknown[] = Array.isArray(raw) ? raw : [raw];
      const files = list.filter(isUploadedFile);
      if (files.length === 0) throw new HttpError(400, "没有收到文件（字段名用 files）");
      if (files.length > MAX_UPLOAD_FILES) throw new HttpError(400, `一次最多上传 ${MAX_UPLOAD_FILES} 个文件`);

      const planned = files.map((file) => {
        const name = safeAssetName(file.name || "");
        if (!name) throw new HttpError(400, `文件名不合法：${file.name}`);
        const dot = name.lastIndexOf(".");
        const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
        if (!UPLOAD_EXTENSIONS.has(ext)) throw new HttpError(415, `不支持的文件类型：${file.name}`);
        if (file.size === 0) throw new HttpError(400, `空文件：${file.name}`);
        if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `文件超过 20MB：${file.name}`);
        return { file, name };
      });

      await mkdir(join(projectDir, ASSETS_DIR), { recursive: true });
      const assets: UploadedAsset[] = [];
      for (const { file, name } of planned) {
        const target = await uniqueAssetPath(projectDir, name);
        await writeFile(target.absolute, Buffer.from(await file.arrayBuffer()));
        assets.push({
          path: `${ASSETS_DIR}/${target.name}`,
          name: target.name,
          bytes: file.size,
          mime: file.type || contentTypeOf(target.name),
          url: `/api/projects/${projectId}/raw/${ASSETS_DIR}/${encodeURIComponent(target.name)}`,
        });
      }
      return json({ assets } satisfies { assets: UploadedAsset[] }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });
};
