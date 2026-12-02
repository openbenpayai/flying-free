import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { readStudioDrafts, selectStudioDraft } from "@/lib/studio-cwd";

export const dynamic = "force-dynamic";

const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

async function allowed(cwd: string): Promise<boolean> {
  return !!cwd && STUDIO_FOLDER.test(basename(cwd)) && existsSync(cwd)
    && isExistingFilePathAllowed(cwd, await getAllowedFileRoots());
}

// GET /api/studio/drafts?cwd=... — the multi-version comparison, or 204 when none.
export async function GET(req: Request) {
  const cwd = new URL(req.url).searchParams.get("cwd") ?? "";
  if (!(await allowed(cwd))) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  const drafts = readStudioDrafts(cwd);
  if (!drafts) return new NextResponse(null, { status: 204 });
  return NextResponse.json({ drafts }, { headers: { "Cache-Control": "no-store" } });
}

// POST /api/studio/drafts  body: { cwd, selected } — record the chosen version.
export async function POST(req: Request) {
  let body: { cwd?: unknown; selected?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid JSON" }, { status: 400 }); }
  const cwd = typeof body.cwd === "string" ? body.cwd : "";
  const selected = typeof body.selected === "string" ? body.selected.trim() : "";
  if (!(await allowed(cwd))) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  if (!selected) return NextResponse.json({ error: "selected is required" }, { status: 400 });
  const drafts = selectStudioDraft(cwd, selected);
  if (!drafts) return NextResponse.json({ error: "no drafts to select" }, { status: 404 });
  return NextResponse.json({ drafts });
}
