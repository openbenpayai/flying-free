/**
 * 健康检查与首屏：`/api/health`、`/api/bootstrap`（一次性给全量）。
 */
import type { Hono } from "hono";
import { builtinToolCatalog } from "../../agent/tools/index.ts";
import type { Bootstrap } from "../api-types.ts";
import type { RouteContext } from "../context.ts";
import type { WorkflowHub } from "../workflow-hub.ts";
import { errorResponse, json } from "../http.ts";
import {
  isProjectId,
  listProjects,
  projectDirOf,
  readProjectSnapshot,
  type ProjectSnapshot,
  type ProjectSummary,
} from "../project.ts";
import { maskAppKeys, readAppKeys } from "../settings.ts";
import { isCanvas } from "../../render/export.ts";

export const registerBootstrap = (app: Hono, ctx: RouteContext, hub: WorkflowHub): void => {
  const { registry, settingsStore, projectsRoot, syncEndpoints, runningProjects, availableModels, endpointSummaries } = ctx;

  app.get("/api/health", (c) => c.json({ ok: true, sessions: registry.ids() }));

  app.get("/api/bootstrap", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      const running = runningProjects();
      // 上次导出被中断的项目：先把阶段从「交付」退回「修改」，否则首屏就卡在一个点不动的导出上
      if (settings.workCwd && settings.projectId && isProjectId(settings.projectId)) {
        await hub.recover(projectDirOf(settings.workCwd, settings.projectId)).catch(() => undefined);
      }
      const [projects, snapshot, modelsList, endpoints, appKeys] = await Promise.all([
        settings.workCwd
          ? listProjects(settings.workCwd, { sessionsRoot: projectsRoot, running })
          : Promise.resolve<ProjectSummary[]>([]),
        settings.workCwd && settings.projectId && isProjectId(settings.projectId)
          ? readProjectSnapshot(settings.workCwd, settings.projectId, {
              sessionsRoot: projectsRoot,
              running,
              previewBase: ctx.previewBase,
            })
          : Promise.resolve<ProjectSnapshot | null>(null),
        availableModels(),
        endpointSummaries(settings),
        readAppKeys(ctx.appKeysFile),
      ]);
      const active = snapshot?.project.id ?? settings.projectId ?? null;
      const session = active
        ? [...registry.ids()]
            .map((id) => registry.get(id))
            .find((candidate) => candidate?.projectId === active)
        : undefined;
      return json({
        settings,
        projects,
        project: snapshot,
        models: modelsList,
        endpoints,
        appKeys: maskAppKeys(appKeys),
        tools: builtinToolCatalog(),
        // 模板库的画幅来自 frontmatter：写错的值在这里滤掉，不让它把预览比例带歪
        templates: ctx.skills.templates().filter((template) => isCanvas(template.canvas)),
        render: { ok: ctx.renderDeps.ok, missing: ctx.renderDeps.missing },
        sessionId: session?.sessionId ?? null,
      } satisfies Bootstrap);
    } catch (error) {
      return errorResponse(error);
    }
  });
};
