import { subscribeExport, getExportJob, type ExportEvent } from "@/lib/studio-export";

export const dynamic = "force-dynamic";

// GET /api/studio/export/[id] — SSE stream of a running export's progress.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getExportJob(id);
  if (!job) return new Response("export not found", { status: 404 });

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: ExportEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        if (event.type === "done" || event.type === "error") {
          try { controller.close(); } catch { /* already closed */ }
          unsubscribe?.();
        }
      };
      // Replay the current state so a late subscriber is not left blank.
      send({ type: "progress", status: job.status, progress: job.progress, phase: job.phase });
      if (job.status === "done" && job.output) { send({ type: "done", output: job.output }); return; }
      if (job.status === "error") { send({ type: "error", error: job.error ?? "failed" }); return; }
      unsubscribe = subscribeExport(id, send);
    },
    cancel() { unsubscribe?.(); },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    },
  });
}
