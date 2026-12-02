import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import path from "path";

/**
 * A fresh folder name for one studio project: local "flying-free-<YYYYMMDD-HHmmss>-<rand>".
 * The timestamp orders projects and the random suffix keeps two projects created
 * in the same second apart. The "flying-free-" prefix marks the folder as a studio
 * project, so its sessions' encoded cwd directory under ~/.pi/agent/sessions/
 * contains "flying-free" and the recent-projects list can filter on it. Only
 * projects created after this change carry the prefix; older folders keep their
 * original name.
 */
export function studioProjectFolderName(now = new Date(), random = Math.random()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = Math.floor(random * 10_000).toString().padStart(4, "0");
  return `flying-free-${stamp}-${suffix}`;
}

/** Where a studio project's files live: a fresh folder directly under the home directory. */
export function studioProjectPath(now = new Date(), home = homedir(), random = Math.random()): string {
  return path.join(home, studioProjectFolderName(now, random));
}

/**
 * The project-settings skill pattern that excludes every skill. In a
 * `.pi/settings.json` it disables the project's own skills; the session loader
 * also reads this marker so a studio project's sessions start with no skills at
 * all (user-level ones included), which the settings pattern alone cannot do.
 */
const DISABLE_ALL_SKILLS_PATTERN = "!**";

/** Marks a folder as a studio project whose sessions load no skills. */
function studioMarkerPath(cwd: string): string {
  return path.join(cwd, ".pi", "studio-project.json");
}

/**
 * Whether the session for `cwd` must skip every skill. Read from the marker
 * file rather than the settings so it holds even before/without project trust.
 */
/** The generation mode recorded for a studio project ("html" | "video"). */
export function readStudioProjectMode(cwd: string): "html" | "video" | null {
  try {
    const raw = readFileSync(studioMarkerPath(cwd), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const mode = (parsed as { mode?: unknown }).mode;
      if (mode === "html" || mode === "video") return mode;
    }
  } catch {
    // No marker (or unreadable): the project's mode is unknown.
  }
  return null;
}

/**
 * Records the generation mode in the project marker, so the recent list can show
 * HTML / VIDEO for a project after a reload (the mode used to live only in the
 * page's state).
 */
export function writeStudioProjectMode(cwd: string, mode: "html" | "video"): void {
  const piDir = path.join(cwd, ".pi");
  mkdirSync(piDir, { recursive: true });
  const marker = studioMarkerPath(cwd);
  let existing: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unreadable: start from a clean object.
  }
  existing.mode = mode;
  writeFileSync(marker, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
}

/**
 * The mode a studio project was generated in. The marker records it from now on;
 * for projects made before that, fall back to the skill it carries: a video
 * project ships html-to-mp4/, an html project only config-to-html/.
 */
export function detectStudioProjectMode(cwd: string): "html" | "video" | null {
  const recorded = readStudioProjectMode(cwd);
  if (recorded) return recorded;
  try {
    if (!existsSync(studioMarkerPath(cwd))) return null;
    return existsSync(path.join(cwd, ".pi", "skills", "video-mode", "html-to-mp4"))
      ? "video"
      : "html";
  } catch {
    return null;
  }
}

export function studioProjectDisablesSkills(cwd: string): boolean {
  try {
    return existsSync(studioMarkerPath(cwd));
  } catch {
    return false;
  }
}

/**
 * The 5-stage pipeline a studio project moves through. Persisted in
 * workflow-state.json so a reload restores the current stage and its artifacts
 * instead of relying on chat context.
 */
export type StudioStage = "brief" | "research" | "drafts" | "preview" | "export";
export const STUDIO_STAGES: StudioStage[] = ["brief", "research", "drafts", "preview", "export"];

export interface StudioWorkflowState {
  /** Current stage; "brief" until the first transition. */
  stage: StudioStage;
  /** Stages finished so far, in order. */
  completed: StudioStage[];
  /** Artifact paths (relative to the project) produced by each stage. */
  artifacts: Partial<Record<StudioStage, string[]>>;
  /** User choices captured in the brief/drafts stages (free-form). */
  choices?: Record<string, unknown>;
  updatedAt: string;
}

/* ---------- Stage 1 brief & Stage 3 drafts (multi-version comparison) ---------- */

/** One multiple-choice question the agent poses in the brief stage. */
export interface StudioBriefQuestion {
  id: string;
  label: string;
  type?: "single" | "multi" | "text";
  options?: Array<{ value: string; label: string; desc?: string }>;
}

export interface StudioBrief {
  questions: StudioBriefQuestion[];
  answers?: Record<string, string | string[]>;
}

/** One narrative direction the agent drafts for comparison in the drafts stage. */
export interface StudioDraftVersion {
  id: string;
  name: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  /** Dimension name → short description, rendered as a highlighted comparison row. */
  highlights?: Record<string, string>;
  frames?: Array<{ index: number; role?: string; durationSec?: number; headline?: string; copy?: string }>;
}

export interface StudioDrafts {
  comparisonDimensions?: string[];
  versions: StudioDraftVersion[];
  /** The chosen version id (or a free-form mix instruction). */
  selected?: string;
}

function draftsPath(cwd: string): string {
  return path.join(cwd, "drafts.json");
}

/** The drafts comparison written by the agent, or null when it has not run. */
export function readStudioDrafts(cwd: string): StudioDrafts | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(draftsPath(cwd), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const drafts = parsed as Partial<StudioDrafts>;
      if (Array.isArray(drafts.versions) && drafts.versions.length) {
        return {
          comparisonDimensions: Array.isArray(drafts.comparisonDimensions) ? drafts.comparisonDimensions : undefined,
          versions: drafts.versions,
          selected: typeof drafts.selected === "string" ? drafts.selected : undefined,
        };
      }
    }
  } catch {
    // No drafts yet.
  }
  return null;
}

/** Record the version the person picked (or a free-form mix instruction). */
export function selectStudioDraft(cwd: string, selected: string): StudioDrafts | null {
  const drafts = readStudioDrafts(cwd);
  if (!drafts) return null;
  const next: StudioDrafts = { ...drafts, selected };
  writeFileSync(draftsPath(cwd), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

/* ---------- Stage 2 research (parallel collection) ---------- */

/** One fact the research stage collected, with its source. */
export interface StudioResearchFact {
  claim: string;
  source?: string;
  detail?: string;
}

/** One parallel collection track (a research subagent's lane). */
export interface StudioResearchLane {
  id: string;
  /** Lane title, e.g. "核心事实与数据" / "类比与叙事素材". */
  title: string;
  /** running | done | failed — surfaced as the parallel progress strip. */
  status?: "running" | "done" | "failed";
  facts?: StudioResearchFact[];
  /** Free-form summary of what this lane found. */
  summary?: string;
}

export interface StudioResearch {
  lanes: StudioResearchLane[];
  /** Misconceptions or controversies to avoid, if any. */
  cautions?: string[];
}

function researchPath(cwd: string): string {
  return path.join(cwd, "research.json");
}

/** The research the agent gathered, or null when the stage has not run. */
export function readStudioResearch(cwd: string): StudioResearch | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(researchPath(cwd), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const research = parsed as Partial<StudioResearch>;
      if (Array.isArray(research.lanes) && research.lanes.length) {
        return {
          lanes: research.lanes,
          cautions: Array.isArray(research.cautions) ? research.cautions : undefined,
        };
      }
    }
  } catch {
    // No research yet.
  }
  return null;
}

/** Replace the research file (the agent writes lanes as it collects). */
export function writeStudioResearch(cwd: string, research: StudioResearch): StudioResearch {
  const next: StudioResearch = {
    lanes: Array.isArray(research.lanes) ? research.lanes : [],
    cautions: Array.isArray(research.cautions) ? research.cautions : undefined,
  };
  writeFileSync(researchPath(cwd), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

function workflowStatePath(cwd: string): string {
  return path.join(cwd, "workflow-state.json");
}

/** The project's workflow state, or a fresh "brief" default when none exists. */
export function readStudioWorkflow(cwd: string): StudioWorkflowState {
  try {
    const parsed: unknown = JSON.parse(readFileSync(workflowStatePath(cwd), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const state = parsed as Partial<StudioWorkflowState>;
      const stage = STUDIO_STAGES.includes(state.stage as StudioStage) ? (state.stage as StudioStage) : "brief";
      return {
        stage,
        completed: Array.isArray(state.completed) ? state.completed.filter((s): s is StudioStage => STUDIO_STAGES.includes(s)) : [],
        artifacts: state.artifacts && typeof state.artifacts === "object" ? state.artifacts : {},
        choices: state.choices && typeof state.choices === "object" ? state.choices : undefined,
        updatedAt: typeof state.updatedAt === "string" ? state.updatedAt : new Date().toISOString(),
      };
    }
  } catch {
    // No state file yet (or unreadable): start at the first stage.
  }
  return { stage: "brief", completed: [], artifacts: {}, updatedAt: new Date().toISOString() };
}

/** Merge a patch into the workflow state and write it back. */
export function updateStudioWorkflow(cwd: string, patch: Partial<StudioWorkflowState>): StudioWorkflowState {
  const current = readStudioWorkflow(cwd);
  const next: StudioWorkflowState = {
    ...current,
    ...patch,
    stage: patch.stage && STUDIO_STAGES.includes(patch.stage) ? patch.stage : current.stage,
    completed: patch.completed
      ? patch.completed.filter((s) => STUDIO_STAGES.includes(s))
      : current.completed,
    artifacts: { ...current.artifacts, ...(patch.artifacts ?? {}) },
    choices: { ...(current.choices ?? {}), ...(patch.choices ?? {}) },
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(workflowStatePath(cwd), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

/** The furthest stage whose artifact actually exists on disk, or null when none does. */
function inferReachedStage(cwd: string): StudioStage | null {
  const has = (name: string) => existsSync(path.join(cwd, name));
  const reached: StudioStage[] = [];
  if (has("brief.json")) reached.push("brief");
  if (readStudioResearch(cwd)) reached.push("research");
  if (readStudioDrafts(cwd)) reached.push("drafts");
  if (has("index.html")) reached.push("preview");
  if (has("index.mp4")) reached.push("export");
  if (reached.length === 0) return null;
  // STUDIO_STAGES is ordered; the last reached stage is the furthest one.
  return reached.reduce((a, b) => (STUDIO_STAGES.indexOf(b) > STUDIO_STAGES.indexOf(a) ? b : a));
}

/**
 * The workflow state reconciled against what the project actually produced.
 *
 * The agent is *asked* to advance workflow-state.json stage by stage, but it does
 * not always do so: a run can write brief/research/drafts and even index.html while
 * leaving the file at "brief"/[]. Trusting the file alone then strands the stage bar
 * on stage 1 with real artifacts underneath. So we treat any stage whose artifact
 * exists as completed, and never report a stage earlier than the artifacts prove.
 */
export function readStudioWorkflowEffective(cwd: string): StudioWorkflowState {
  const state = readStudioWorkflow(cwd);
  const inferred = inferReachedStage(cwd);
  if (!inferred) return state;
  const completed = [...new Set<StudioStage>([...state.completed, ...STUDIO_STAGES.filter((s) => STUDIO_STAGES.indexOf(s) < STUDIO_STAGES.indexOf(inferred))])];
  const stage = STUDIO_STAGES.indexOf(inferred) > STUDIO_STAGES.indexOf(state.stage) ? inferred : state.stage;
  return { ...state, stage, completed };
}

/**
 * Writes a studio project's skill policy into its `.pi` folder:
 * - `settings.json` gets `"skills": ["!**"]` (the documented "disable all
 *   skills" setting), merged over anything already there.
 * - `studio-project.json` marks the folder so the session loader also skips
 *   user-level skills.
 * Both are written together, before the folder is put to use.
 */
export function writeStudioProjectSkillPolicy(cwd: string): void {
  const piDir = path.join(cwd, ".pi");
  mkdirSync(piDir, { recursive: true });

  const settingsPath = path.join(piDir, "settings.json");
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch {
    // Absent or unreadable: start from a clean object.
  }
  settings.skills = [DISABLE_ALL_SKILLS_PATTERN];
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");

  writeFileSync(studioMarkerPath(cwd), `${JSON.stringify({ disableSkills: true }, null, 2)}\n`, "utf8");
}
