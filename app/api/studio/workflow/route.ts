import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { readStudioWorkflowEffective, updateStudioWorkflow, STUDIO_STAGES, type StudioStage } from "@/lib/studio-cwd";

export const dynamic = "force-dynamic";

/** Studio project folders are "<YYYYMMDD-HHmmss>-<rand>" under the home dir. */
const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

async function folderAllowed(cwd: string): Promise<boolean> {
  if (!cwd || !STUDIO_FOLDER.test(basename(cwd))) return false;
  if (!existsSync(cwd)) return false;
  return isExistingFilePathAllowed(cwd, await getAllowedFileRoots());
}

// GET /api/studio/workflow?cwd=... — the project's workflow state, or a fresh default.
export async function GET(req: Request) {
  const cwd = new URL(req.url).searchParams.get("cwd") ?? "";
  if (!(await folderAllowed(cwd))) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return NextResponse.json({ state: readStudioWorkflowEffective(cwd) }, { headers: { "Cache-Control": "no-store" } });
}

// POST /api/studio/workflow  body: { cwd, stage?, completed?, artifacts?, choices? }
// Advances/records the pipeline stage; used by the UI and the agent between stages.
export async function POST(req: Request) {
  let body: {
    cwd?: unknown; stage?: unknown; completed?: unknown;
    artifacts?: unknown; choices?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  const cwd = typeof body.cwd === "string" ? body.cwd : "";
  if (!(await folderAllowed(cwd))) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  const stage = typeof body.stage === "string" && STUDIO_STAGES.includes(body.stage as StudioStage)
    ? (body.stage as StudioStage)
    : undefined;
  const completed = Array.isArray(body.completed)
    ? body.completed.filter((s): s is StudioStage => typeof s === "string" && STUDIO_STAGES.includes(s as StudioStage))
    : undefined;
  const artifacts = body.artifacts && typeof body.artifacts === "object" ? body.artifacts as Record<string, string[]> : undefined;
  const choices = body.choices && typeof body.choices === "object" ? body.choices as Record<string, unknown> : undefined;
  const state = updateStudioWorkflow(cwd, { stage, completed, artifacts, choices });
  return NextResponse.json({ state }, { headers: { "Cache-Control": "no-store" } });
}
