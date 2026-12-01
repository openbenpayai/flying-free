import { NextResponse } from "next/server";
import { subagentDebugSnapshot } from "@/lib/subagent-runtime";

export const dynamic = "force-dynamic";

/**
 * GET /api/studio/subagents?sessionId=... — the subagent runs under this session
 * (any depth), for the Studio parallel-task strip. Reads the run table only; it
 * never starts, cancels or aborts a run, and exposes no task text or results.
 */
export async function GET(req: Request) {
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "";
  if (!sessionId) return NextResponse.json({ runs: [] }, { headers: { "Cache-Control": "no-store" } });
  const { runs } = subagentDebugSnapshot(sessionId);
  return NextResponse.json({
    runs: runs
      // Only what is still in flight: the strip is about parallel work happening now.
      .filter((run) => run.status === "running" || run.status === "queued")
      .map((run) => ({
        sessionId: run.sessionId,
        profile: run.profile,
        status: run.status,
        background: run.background,
        dispatchedAt: run.dispatchedAt,
      })),
  }, { headers: { "Cache-Control": "no-store" } });
}
