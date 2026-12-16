/**
 * 项目：快照、文件内容、静态资源、选稿、新建 / 重命名 / 归档。
 * 所有路径都过 `resolveProjectFile`（项目内相对路径），越界一律 400。
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
import type { RouteContext } from "../context.ts";
import type { WorkflowHub } from "../workflow-hub.ts";
import { errorResponse, json } from "../http.ts";
import {
  contentTypeOf,
  ensureProject,
  listProjects,
  newProjectId,
  projectDirOf,
  readProjectSnapshot,
  readTextFile,
  resolveProjectFile,
  selectDraft,
  writeProjectMeta,
} from "../project.ts";
import { HttpError } from "../registry.ts";
import { isCanvas } from "../../render/export.ts";

export const registerProjects = (app: Hono, ctx: RouteContext, hub: WorkflowHub): void => {
  const { settingsStore, projectsRoot, runningProjects, requireWorkCwd, requireProject, previewBase } = ctx;

  app.get("/api/projects", async (c) => {
    try {
      const workCwd = await requireWorkCwd();
      return json({
        projects: await listProjects(workCwd, {
          sessionsRoot: projectsRoot,
          running: runningProjects(),
          includeArchived: c.req.query("archived") === "1",
        }),
      });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /**
   * 新建项目：建空目录 + 元信息；会话在第一次发消息时才建。
   *
   * 可带 `template`（首屏模板库选中的 id）与 `canvas`：都写进 `.project.json`，
   * 模型每轮从 `<project_state>` 读到它们就知道该先 read_skill 哪个模板、按什么画幅出页。
   * 模板 id 必须是随包技能里真实存在的，否则界面上"选了个不存在的模板"而模型什么都读不到。
   */
  app.post("/api/projects", async (c) => {
    try {
      const workCwd = await requireWorkCwd();
      const body = (await c.req.json().catch(() => ({}))) as { title?: unknown; template?: unknown; canvas?: unknown };
      const template = typeof body.template === "string" ? body.template.trim() : "";
      if (template && !ctx.skills.get(template)) {
        throw new HttpError(400, `没有这个模板：${template}`);
      }
      const canvas = typeof body.canvas === "string" ? body.canvas.trim() : "";
      if (canvas && !isCanvas(canvas)) {
        throw new HttpError(400, `不支持的画幅：${canvas}（可选 16:9 / 9:16 / 1:1 / 4:5）`);
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        const id = newProjectId();
        const dir = projectDirOf(workCwd, id);
        if (existsSync(dir)) continue;
        const meta = await ensureProject(dir, id);
        const patch: { title?: string; template?: string; canvas?: string } = {};
        if (typeof body.title === "string" && body.title.trim()) patch.title = body.title.trim();
        if (template) patch.template = template;
        if (canvas) patch.canvas = canvas;
        if (Object.keys(patch).length > 0) await writeProjectMeta(dir, patch);
        await settingsStore.update({ projectId: id });
        return json({ id, dir, createdAt: meta.createdAt }, 201);
      }
      throw new HttpError(500, "没能创建项目目录，请重试");
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/projects/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const { workCwd, projectDir } = await requireProject(id);
      // 上次导出到一半进程没了：状态会停在「交付」但没人收尾，读快照时先捞回来
      await hub.recover(projectDir);
      const snapshot = await readProjectSnapshot(workCwd, id, {
        sessionsRoot: projectsRoot,
        running: runningProjects(),
        previewBase,
      });
      if (!snapshot) throw new HttpError(404, `项目不存在：${id}`);
      return json(snapshot);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.patch("/api/projects/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const body = (await c.req.json().catch(() => ({}))) as { title?: unknown; archived?: unknown };
      const patch: { title?: string; archived?: boolean } = {};
      if (typeof body.title === "string") patch.title = body.title.trim();
      if (typeof body.archived === "boolean") patch.archived = body.archived;
      const meta = await writeProjectMeta(projectDir, patch);
      return json({ id, title: meta.title ?? null, archived: meta.archived === true });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 选稿：把选中的方向写回 drafts.json（agent 下一轮读它）。 */
  app.post("/api/projects/:id/drafts/select", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const body = (await c.req.json().catch(() => ({}))) as { selected?: unknown };
      const selected = typeof body.selected === "string" ? body.selected.trim() : "";
      if (!selected) return json({ error: "selected 不能为空" }, 400);
      const drafts = await selectDraft(projectDir, selected);
      if (!drafts) return json({ error: "这个项目还没有草稿可选" }, 404);
      return json({ drafts });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 项目内文件内容（原始数据抽屉 / 预览）。 */
  app.get("/api/projects/:id/files/content", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const path = c.req.query("path") ?? "";
      if (!path) return json({ error: "缺少 path" }, 400);
      if (!existsSync(await resolveProjectFile(projectDir, path))) {
        return json({ error: `文件不存在：${path}` }, 404);
      }
      return json(await readTextFile(projectDir, path));
    } catch (error) {
      return errorResponse(error);
    }
  });

  /**
   * 项目内的静态资源（画布 iframe 用 page.html，播放器用项目标题命名的成片 mp4）。
   * 路径经 resolveInside 守卫；`?download=1` 时带附件头。
   */
  app.get("/api/projects/:id/raw/*", async (c) => {
    try {
      const id = c.req.param("id");
      const { projectDir } = await requireProject(id);
      const relativePath = decodeURIComponent(c.req.path.split(`/api/projects/${id}/raw/`)[1] ?? "");
      if (!relativePath) return json({ error: "缺少文件路径" }, 400);
      const absolute = await resolveProjectFile(projectDir, relativePath);
      const body = await readFile(absolute).catch(() => undefined);
      if (!body) return json({ error: `文件不存在：${relativePath}` }, 404);
      const headers: Record<string, string> = {
        "content-type": contentTypeOf(relativePath),
        "cache-control": "no-store",
      };
      if (c.req.query("download") === "1") {
        const name = relativePath.split("/").pop() ?? "download";
        headers["content-disposition"] = `attachment; filename="${encodeURIComponent(name)}"`;
      }
      return new Response(body, { headers });
    } catch (error) {
      return errorResponse(error);
    }
  });
};
