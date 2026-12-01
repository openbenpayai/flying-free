import { NextResponse } from "next/server";
import { mkdirSync } from "fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { allowFileRoot, getAllowedFileRoots } from "@/lib/file-access";
import { studioProjectPath, writeStudioProjectSkillPolicy } from "@/lib/studio-cwd";
import { trustFreshFolderAndWrite } from "@/lib/project-trust";

function createUniqueProjectDir(): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const dir = studioProjectPath();
    try {
      mkdirSync(dir);
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  // Astronomically unlikely after 8 random names, but never fail a new project.
  const dir = studioProjectPath();
  mkdirSync(dir, { recursive: true });
  return dir;
}

// POST /api/studio/cwd
// Creates a fresh ~/<timestamp>-<random> folder for a new studio project and
// returns it, so generated files never land inside the flying-free checkout. The
// folder is registered as an allowed file root right away (like cwd/validate
// and agent/new), so project-trust, models and file routes can read it before
// the session exists.
export async function POST() {
  try {
    const cwd = createUniqueProjectDir();
    allowFileRoot(cwd);

    // Studio projects start with no skills: write the policy ({"skills":["!**"]}
    // plus a marker the session loader reads) and trust the fresh folder in the
    // same step, since a project settings file only applies once trusted.
    try {
      const agentDir = getAgentDir();
      const result = await trustFreshFolderAndWrite(
        cwd,
        agentDir,
        () => writeStudioProjectSkillPolicy(cwd),
        { knownFolders: await getAllowedFileRoots() },
      );
      if (!result.ok) {
        // Never fail project creation over trust; the marker still makes the
        // session loader skip skills even when the trust store was unavailable.
        const reason = "error" in result ? result.error : String(result.writeError);
        console.warn(`[studio] could not trust new project ${cwd}: ${reason}`);
        writeStudioProjectSkillPolicy(cwd);
      }
    } catch (error) {
      console.warn(`[studio] could not set the skill policy for ${cwd}: ${String(error)}`);
      try {
        writeStudioProjectSkillPolicy(cwd);
      } catch {
        // Best effort; project creation still succeeds.
      }
    }

    return NextResponse.json({ cwd });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
