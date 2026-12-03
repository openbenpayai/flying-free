import { NextResponse } from "next/server";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { basename, join } from "path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { writeStudioProjectMode, updateStudioWorkflow } from "@/lib/studio-cwd";
import {
  STUDIO_INSTRUCTIONS_MARKER,
  studioModeAgentsDocument,
  studioModeSkillDirName,
  studioModeSkillDocument,
} from "@/lib/studio-mode-instructions";

// The studio names each new project folder "<YYYYMMDD-HHmmss>-<rand>". Only those
// folders get studio files written, so opening an unrelated session in the studio
// can never drop files into someone's real project.
const STUDIO_FOLDER = /^(?:flying-free-)?\d{8}-\d{6}-\d{4}$/;

// POST /api/studio/instructions  body: { cwd, mode: "html" | "video" }
// Writes two things: the mode's workflow as a project skill
// (.pi/skills/<mode>-mode/SKILL.md), which the session loads via the additional
// skill path rpc-manager passes; and a short AGENTS.md carrying the hard rules.
// A skill only appears in the system prompt as name + description + location, so
// the model has to choose to read it; AGENTS.md is injected in full, which keeps
// "produce a file" from being lost when the model never opens the skill. The other
// mode's skill is dropped so exactly one workflow is active.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null) as { cwd?: unknown; mode?: unknown } | null;
    const cwd = typeof body?.cwd === "string" ? body.cwd : "";
    const mode = body?.mode === "video" ? "video" : "html";
    if (!cwd) return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    if (!STUDIO_FOLDER.test(basename(cwd))) return NextResponse.json({ ok: true, skipped: true });
    if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const skillsRoot = join(cwd, ".pi", "skills");
    const skillDirName = studioModeSkillDirName(mode);
    const skillFile = join(skillsRoot, skillDirName, "SKILL.md");
    mkdirSync(join(skillsRoot, skillDirName), { recursive: true });
    writeFileSync(skillFile, studioModeSkillDocument(mode), "utf8");
    // Remember the mode on the project so the recent list can label it later.
    writeStudioProjectMode(cwd, mode);

    // A new generation (re)starts the pipeline at the brief stage. Existing
    // artifacts stay on disk; only the stage pointer and completion reset.
    updateStudioWorkflow(cwd, {
      stage: "brief",
      completed: [],
      artifacts: {},
      choices: {},
    });

    // The engine ships beside the source tree; process.cwd() is the app root (the
    // repo in dev, Resources/app once packaged). The SKILL.md we write tells the
    // model to drive this engine, so a missing copy is fatal: without this guard a
    // packaging omission would silently degrade every page to hand-written HTML.
    const genSrc = join(process.cwd(), "skills", "html-mode", "config-to-html");
    if (!existsSync(genSrc)) {
      return NextResponse.json(
        {
          error: `Generation engine missing at ${genSrc}. The app bundle must ship skills/html-mode/config-to-html.`,
        },
        { status: 500 },
      );
    }

    // A video project builds its page with the html skill, so it carries both: the
    // video skill only renders, and delegates the page workflow to html-mode.
    if (mode === "video") {
      const htmlSkillDir = join(skillsRoot, studioModeSkillDirName("html"));
      mkdirSync(htmlSkillDir, { recursive: true });
      writeFileSync(join(htmlSkillDir, "SKILL.md"), studioModeSkillDocument("html"), "utf8");
      cpSync(genSrc, join(htmlSkillDir, "config-to-html"), { recursive: true });
      const renderSrc = join(process.cwd(), "skills", "video-mode", "html-to-mp4");
      if (!existsSync(renderSrc)) {
        return NextResponse.json(
          {
            error: `Render script missing at ${renderSrc}. The app bundle must ship skills/video-mode/html-to-mp4.`,
          },
          { status: 500 },
        );
      }
      cpSync(renderSrc, join(skillsRoot, skillDirName, "html-to-mp4"), { recursive: true });
      // An earlier layout put the generator under video-mode too; the html skill
      // owns it now, so a stale copy would only confuse which engine is current.
      const staleGen = join(skillsRoot, skillDirName, "config-to-html");
      if (existsSync(staleGen)) {
        try { rmSync(staleGen, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    } else {
      // The html skill owns the generator: config JSON -> index.html.
      cpSync(genSrc, join(skillsRoot, skillDirName, "config-to-html"), { recursive: true });
    }

    // Drop the other mode's workflow skill so a project has one entry point. A video
    // project keeps html-mode (it is part of its workflow), only its own SKILL.md.
    if (mode === "html") {
      const videoSkill = join(skillsRoot, studioModeSkillDirName("video"), "SKILL.md");
      if (existsSync(videoSkill)) {
        try { unlinkSync(videoSkill); } catch { /* best effort */ }
      }
    }

    // A short AGENTS.md with the hard rules, rewritten on every generate so it
    // always matches the current mode. Never touch a file the person authored:
    // only one carrying our marker is ours to replace.
    const agentsFile = join(cwd, "AGENTS.md");
    if (existsSync(agentsFile)) {
      try {
        const current = readFileSync(agentsFile, "utf8");
        if (!current.trimStart().startsWith(STUDIO_INSTRUCTIONS_MARKER)) {
          return NextResponse.json({
            ok: true,
            mode,
            skill: join(".pi", "skills", skillDirName, "SKILL.md"),
            agents: "kept (user-authored)",
          });
        }
      } catch { /* best effort */ }
    }
    writeFileSync(agentsFile, studioModeAgentsDocument(mode), "utf8");

    return NextResponse.json({
      ok: true,
      mode,
      skill: join(".pi", "skills", skillDirName, "SKILL.md"),
      agents: "AGENTS.md",
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
