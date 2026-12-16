/**
 * 导出 job（workflow-design §8）：UI 的「导出成片」入口。
 * - 项目级互斥：同一时刻一个项目只允许一个导出，第二个请求 409 `export_busy`。
 * - 进度 / 完成 / 失败走会话总线（`export_progress` / `export_done` / `export_error`）。
 * - 完成或失败后把信号交给状态机（`deliver → revise`），由 `WorkflowBinding` 落 note、换阶段指令。
 * - 模型的 `render_video` 工具调同一个 `exportVideo`，不经过这里。
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../agent/session.ts";
import { PAGE_FILE } from "../artifacts.ts";
import type { WorkflowBinding } from "../studio/binding.ts";
import { ExportError, exportVideo, isCanvas, type Canvas } from "../render/export.ts";
import { HttpError } from "./registry.ts";

interface Job {
  id: string;
  projectDir: string;
  sessionId: string;
  controller: AbortController;
}

export interface ExportManagerOptions {
  /** 测试用：换掉导出实现 */
  run?: typeof exportVideo;
}

export class ExportManager {
  private readonly jobs = new Map<string, Job>();
  private readonly run: typeof exportVideo;

  constructor(options: ExportManagerOptions = {}) {
    this.run = options.run ?? exportVideo;
  }

  isBusy(projectDir: string): boolean {
    return this.jobs.has(projectDir);
  }

  /** 校验（阶段、页面、互斥）→ 迁移到「交付」→ 起 job。HTTP 立刻返回，进度走 SSE。 */
  async start(session: Session, binding: WorkflowBinding, options: { canvas?: string } = {}): Promise<{ jobId: string; stage: string }> {
    const projectDir = session.projectDir;
    if (this.jobs.has(projectDir)) throw new HttpError(409, "export_busy：这个项目正在导出，先等它完成或取消");
    binding.workflow.validate({ type: "start_export" });
    if (!existsSync(join(projectDir, PAGE_FILE))) throw new HttpError(404, `项目里还没有 ${PAGE_FILE}，先让 agent 生成页面`);
    const canvas = options.canvas;
    if (canvas !== undefined && !isCanvas(canvas)) throw new HttpError(400, `不支持的画幅：${canvas}（可选 16:9 / 9:16 / 1:1 / 4:5）`);

    const job: Job = { id: randomUUID(), projectDir, sessionId: session.sessionId, controller: new AbortController() };
    // 先占位再 await：并发的第二个请求立刻看到 export_busy
    this.jobs.set(projectDir, job);
    try {
      const applied = await binding.runAction({ type: "start_export" }, { key: `export:${job.id}:start` });
      void this.runJob(session, binding, job, canvas as Canvas | undefined).finally(() => {
        if (this.jobs.get(projectDir) === job) this.jobs.delete(projectDir);
      });
      return { jobId: job.id, stage: applied.stage };
    } catch (error) {
      this.jobs.delete(projectDir);
      throw error;
    }
  }

  /** 取消某个会话发起的导出；没有在跑就返回 false。 */
  cancel(sessionId: string): boolean {
    const job = [...this.jobs.values()].find((item) => item.sessionId === sessionId);
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  private async runJob(session: Session, binding: WorkflowBinding, job: Job, canvas: Canvas | undefined): Promise<void> {
    try {
      const result = await this.run({
        projectDir: job.projectDir,
        ...(canvas === undefined ? {} : { canvas }),
        signal: job.controller.signal,
        onProgress: (progress) => session.bus.publish({ type: "export_progress", ...progress }),
      });
      session.bus.publish({
        type: "export_done",
        mp4: result.mp4,
        width: result.width,
        height: result.height,
        fps: result.fps,
        durationMs: result.durationMs,
        totalFrames: result.totalFrames,
        bytes: result.bytes,
        warnings: result.warnings,
      });
      session.bus.publish({ type: "project_changed" });
      await binding.observe({ kind: "export_done", key: `export:${job.id}:done`, mp4: result.mp4, durationMs: result.durationMs });
    } catch (error) {
      const message =
        error instanceof ExportError
          ? [error.message, error.hint].filter(Boolean).join("\n")
          : error instanceof Error
            ? error.message
            : String(error);
      session.bus.publish({ type: "export_error", message });
      await binding.observe({ kind: "export_error", key: `export:${job.id}:error` });
    }
  }
}
