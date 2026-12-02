import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { readStudioResearch, writeStudioResearch, type StudioResearch } from "@/lib/studio-cwd";

export const dynamic = "force-dynamic";

const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

async function allowed(cwd: string): Promise<boolean> {
  return !!cwd && STUDIO_FOLDER.test(basename(cwd)) && existsSync(cwd)
    && isExistingFilePathAllowed(cwd, await getAllowedFileRoots());
}

// GET /api/studio/research?cwd=... — collected research, or 204 when none yet.
export async function GET(req: Request) {
  const cwd = new URL(req.url).searchParams.get("cwd") ?? "";
  if (!(await allowed(cwd))) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  const research = readStudioResearch(cwd);
  if (!research) return new NextResponse(null, { status: 204 });
  return NextResponse.json({ research }, { headers: { "Cache-Control": "no-store" } });
}

// PUT /api/studio/research  body: { cwd, research } — the agent writes lanes/facts.
export async function PUT(req: Request) {
  let body: { cwd?: unknown; research?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }
  const cwd = typeof body.cwd === "string" ? body.cwd : "";
  if (!(await allowed(cwd))) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  const r = body.research as Partial<StudioResearch> | undefined;
  if (!r || typeof r !== "object" || !Array.isArray(r.lanes)) {
    return NextResponse.json({ error: "research.lanes is required" }, { status: 400 });
  }
  const research = writeStudioResearch(cwd, { lanes: r.lanes, cautions: r.cautions });
  return NextResponse.json({ research });
}
