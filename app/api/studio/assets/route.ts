import { NextResponse } from "next/server";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, extname, basename } from "node:path";

export const dynamic = "force-dynamic";

/** Studio project folders are `YYYYMMDD-HHmmss-xxxx` under the home directory. */
const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

const MIME_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
};

/**
 * Saves images attached to a studio prompt into `<cwd>/assets/` and returns their
 * relative paths. The chat transcript alone is not enough: the page builder reads
 * files from the project, so an attached reference image has to exist on disk for
 * a generated page to actually use it.
 */
/** Text documents (TXT / Markdown) we can ingest directly. PDF needs a parser we do
 *  not ship, so it is refused with a clear message rather than half-supported. */
const DOC_EXT = new Set([".txt", ".md", ".markdown", ".text"]);

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      cwd?: unknown;
      images?: Array<{ data?: unknown; mimeType?: unknown; name?: unknown }>;
      documents?: Array<{ name?: unknown; text?: unknown }>;
    };
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    const images = Array.isArray(body.images) ? body.images : [];
    const documents = Array.isArray(body.documents) ? body.documents : [];
    if (!cwd || !STUDIO_FOLDER.test(basename(cwd))) {
      return NextResponse.json({ error: "not a studio project folder" }, { status: 400 });
    }
    if (!existsSync(cwd)) {
      return NextResponse.json({ error: "project folder not found" }, { status: 404 });
    }
    const assetsDir = join(cwd, "assets");
    mkdirSync(assetsDir, { recursive: true });

    const saved: Array<{ path: string; name: string }> = [];
    for (const [index, image] of images.entries()) {
      const data = typeof image?.data === "string" ? image.data : "";
      if (!data) continue;
      const mime = typeof image?.mimeType === "string" ? image.mimeType : "";
      const ext = MIME_EXT[mime] ?? extname(typeof image?.name === "string" ? image.name : "") ?? "";
      if (!ext) continue;
      // Stable, readable names: the prompt references them by path.
      const name = `ref-${String(index + 1).padStart(2, "0")}${ext}`;
      writeFileSync(join(assetsDir, name), Buffer.from(data, "base64"));
      saved.push({ path: `assets/${name}`, name });
    }
    // Documents arrive as already-extracted plain text (a .txt/.md upload). Save
    // each under assets/ and hand back its relative path so the agent can read it.
    const savedDocs: Array<{ path: string; name: string }> = [];
    for (const [index, doc] of documents.entries()) {
      const text = typeof doc?.text === "string" ? doc.text : "";
      if (!text.trim()) continue;
      const original = typeof doc?.name === "string" ? doc.name : `doc-${index + 1}.txt`;
      const ext = extname(original).toLowerCase();
      if (ext === ".pdf") {
        return NextResponse.json(
          { error: "PDF 暂不支持直接解析，请另存为 .txt 或 .md 后上传" },
          { status: 400 },
        );
      }
      const suffix = DOC_EXT.has(ext) ? ext : ".txt";
      const name = `doc-${String(index + 1).padStart(2, "0")}${suffix}`;
      writeFileSync(join(assetsDir, name), text, "utf8");
      savedDocs.push({ path: `assets/${name}`, name });
    }

    if (!saved.length && !savedDocs.length) {
      return NextResponse.json({ error: "没有可用的图片或文档" }, { status: 400 });
    }
    return NextResponse.json({ images: saved, documents: savedDocs });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
