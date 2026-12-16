/**
 * 设置、工作目录浏览、可用模型、TTS / 联网搜索密钥。
 * 密钥只写不读：接口回给前端的永远是 `set` + 末四位。
 */
import type { Hono } from "hono";
import type { RouteContext } from "../context.ts";
import { createDirectory, listDirectories } from "../dirs.ts";
import { errorResponse, json } from "../http.ts";
import { isProjectId } from "../project.ts";
import { maskAppKeys, MAX_MAX_TURNS, MIN_MAX_TURNS, parseMaxTurns, readAppKeys, updateAppKeys, type AppSettings } from "../settings.ts";

export const registerSettings = (app: Hono, ctx: RouteContext): void => {
  const { settingsStore, syncEndpoints, availableModels, registry } = ctx;

  app.get("/api/settings", async (c) => {
    try {
      return json(await settingsStore.read());
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.patch("/api/settings", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const patch: Partial<AppSettings> = {};
      if ("workCwd" in body) {
        const value = typeof body.workCwd === "string" ? body.workCwd.trim() : "";
        if (value) {
          const listing = await listDirectories(value);
          patch.workCwd = listing.path;
        } else {
          patch.workCwd = null;
        }
      }
      if ("projectId" in body) {
        const value = typeof body.projectId === "string" ? body.projectId.trim() : "";
        patch.projectId = value && isProjectId(value) ? value : null;
      }
      if ("defaultModel" in body) {
        const value = body.defaultModel;
        if (value && typeof value === "object" && typeof (value as { provider?: unknown }).provider === "string" && typeof (value as { model?: unknown }).model === "string") {
          patch.defaultModel = { provider: (value as { provider: string }).provider, model: (value as { model: string }).model };
        } else {
          patch.defaultModel = null;
        }
      }
      if ("disabledTools" in body && Array.isArray(body.disabledTools)) {
        patch.disabledTools = body.disabledTools.filter((item): item is string => typeof item === "string");
      }
      if ("maxTurns" in body) {
        const value = parseMaxTurns(body.maxTurns);
        if (value === undefined) {
          return json({ error: `最大回合数需为 ${MIN_MAX_TURNS}–${MAX_MAX_TURNS} 的整数` }, 400);
        }
        patch.maxTurns = value;
      }
      const next = await settingsStore.update(patch);
      syncEndpoints(next);
      // 已经开着的会话也立刻换上限：触到上限后改设置不用重开会话
      for (const id of registry.ids()) registry.get(id)?.setMaxTurns(next.maxTurns);
      return json(next);
    } catch (error) {
      return errorResponse(error);
    }
  });

  /** 目录浏览（工作目录选择器）。 */
  app.get("/api/fs/dirs", async (c) => {
    try {
      return json(await listDirectories(c.req.query("path")));
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/api/fs/dirs", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; name?: unknown };
      const created = await createDirectory(
        typeof body.path === "string" ? body.path : "",
        typeof body.name === "string" ? body.name : "",
      );
      return json({ path: created }, 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.get("/api/models", async (c) => {
    try {
      const settings = await settingsStore.read();
      syncEndpoints(settings);
      return json({ models: await availableModels() });
    } catch (error) {
      return errorResponse(error);
    }
  });

  /* ───────── TTS / 联网搜索密钥 ───────── */

  app.get("/api/settings/keys", async (c) => {
    try {
      return json(maskAppKeys(await readAppKeys(ctx.appKeysFile)));
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.put("/api/settings/keys", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      for (const field of ["ttsKey", "ttsUrl", "webSearchKey", "webSearchUrl"]) {
        if (field in body) patch[field] = body[field];
      }
      const keys = await updateAppKeys(patch, ctx.appKeysFile);
      return json(maskAppKeys(keys));
    } catch (error) {
      return errorResponse(error);
    }
  });
};
