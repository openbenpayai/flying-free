import { NextResponse } from "next/server";
import { maskAppKeys, readAppKeys, updateAppKeys, type AppKeys } from "@/lib/app-keys";

export const dynamic = "force-dynamic";

// GET /api/settings/keys — whether each standalone-tool key is configured (masked,
// never the secret). PUT saves one or more keys; "" clears, an omitted field is kept.
export async function GET() {
  return NextResponse.json(maskAppKeys(readAppKeys()), { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  // Only these fields are accepted.
  const patch: Partial<Record<keyof AppKeys, unknown>> = {};
  for (const field of ["ttsKey", "ttsUrl", "webSearchKey", "webSearchUrl"] as const) {
    if (field in body) patch[field] = body[field];
  }
  try {
    const keys = updateAppKeys(patch);
    return NextResponse.json(maskAppKeys(keys), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
