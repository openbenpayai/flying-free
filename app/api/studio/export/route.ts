import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { startExport } from "@/lib/studio-export";
import { updateStudioWorkflow } from "@/lib/studio-cwd";

export const dynamic = "force-dynamic";

const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

// POST /api/studio/export  body: { cwd }  — start an HTML -> MP4 render (no LLM).
export async function POST(req: Request) {
  let body: { cwd?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }
  const cwd = typeof body.cwd === "string" ? body.cwd : "";
  if (!cwd || !STUDIO_FOLDER.test(basename(cwd)) || !existsSync(cwd)
    || !isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  const { job, error } = startExport(cwd);
  if (error) return NextResponse.json({ error }, { status: 400 });
  // Rendering the film is the pipeline's last stage: record it so the bar shows
  // 导出 instead of sitting on 预览 forever. A failed write must not fail the
  // export itself — the render is already running.
  try {
    updateStudioWorkflow(cwd, {
      stage: "export",
      completed: ["brief", "research", "drafts", "preview"],
    });
  } catch { /* the render still runs */ }
  return NextResponse.json({ id: job!.id, status: job!.status });
}
