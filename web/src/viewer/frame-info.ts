/**
 * 「复制当前画面信息」的纯文本生成器。
 *
 * 供 Viewer 把当前预览画面（项目、场景、时间、规格、版本）交给外部排查或协作；
 * 不依赖 DOM，旧页面没有场景协议时自动降级为时间 / 画幅 / 版本信息。
 */
export interface FrameInfoScene {
  id?: string;
  name?: string;
  startMs?: number;
  endMs?: number;
  index?: number;
  total?: number;
}

export interface FrameInfoInput {
  projectId: string;
  title: string;
  revision: string;
  fingerprint?: string | null;
  width: number;
  height: number;
  specKey?: string;
  canvas?: string;
  mode: "timeline" | "pages" | "interactive" | "video";
  timeMs: number;
  durationMs?: number;
  scene?: FrameInfoScene | null;
  hasAudio?: boolean;
}

export const formatFrameClock = (ms: number): string => {
  const total = Math.max(0, Math.round(ms));
  const minutes = Math.floor(total / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));
  return `${pad2(minutes)}:${pad2(seconds)}.${String(millis).padStart(3, "0")}`;
};

const MODE_LABEL: Record<FrameInfoInput["mode"], string> = {
  timeline: "时间线",
  pages: "分页",
  interactive: "自由交互",
  video: "MP4 成片",
};

export const frameInfoText = (input: FrameInfoInput): string => {
  const scene = input.scene ?? null;
  const sceneLabel = scene
    ? `${scene.name && scene.name.trim() ? scene.name.trim() : "未命名场景"}${
        scene.id ? ` [${scene.id}]` : ""
      }`
    : "未声明场景";
  const lines = [
    `项目：${input.title} (${input.projectId})`,
    `画面：${sceneLabel}`,
    input.mode === "pages"
      ? `页码：${scene ? `${(scene.index ?? 0) + 1} / ${Math.max(1, scene.total ?? (scene.index ?? 0) + 1)}` : "—"}`
      : `全局时间：${formatFrameClock(input.timeMs)}（${Math.round(input.timeMs)} ms）${
          input.durationMs && input.durationMs > 0 ? ` / ${formatFrameClock(input.durationMs)}` : ""
        }`,
  ];
  if (scene && input.mode !== "pages") {
    const localMs = Math.max(0, input.timeMs - (scene.startMs ?? 0));
    lines.push(`场景内时间：${formatFrameClock(localMs)}（${Math.round(localMs)} ms）`);
  }
  const canvas = input.canvas ? `${input.canvas} · ` : "";
  const spec = input.specKey ? ` · ${input.specKey}` : "";
  lines.push(`画幅：${canvas}${input.width}×${input.height}${spec}`);
  lines.push(`模式：${MODE_LABEL[input.mode]}${input.hasAudio ? " · 有音频" : ""}`);
  lines.push(`版本：${input.revision || "—"}`);
  if (input.fingerprint) lines.push(`指纹：${input.fingerprint}`);
  return lines.join("\n");
};
