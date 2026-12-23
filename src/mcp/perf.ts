/**
 * 全流程性能统计：按项目记录每次 MCP 工具调用的耗时、返回文本字符数与图片数。
 * 用于回答「时间花在哪里、上下文被什么吃掉了」，不改动任何创作产物。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteJson } from "../shared/fs.ts";

export const PERF_FILE = ".ff/perf.json";
const PERF_LIMIT = 500;

export interface ToolPerfCall {
  /** 调用结束时间（毫秒时间戳） */
  at: number;
  tool: string;
  durationMs: number;
  /** 返回的 text 内容总字符数（不含图片） */
  textChars: number;
  /** 返回的图片数量 */
  images: number;
}

export interface ToolPerfToolSummary {
  calls: number;
  durationMs: number;
  textChars: number;
  images: number;
}

export interface ToolPerfSummary {
  calls: number;
  /** 首末调用之间的墙钟跨度（包含 AI 思考与用户等待） */
  wallMs: number;
  /** 工具自身耗时合计 */
  toolMs: number;
  /** wallMs - toolMs，近似 AI 思考 / 等待时间 */
  thinkMs: number;
  textChars: number;
  images: number;
  byTool: Record<string, ToolPerfToolSummary>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonNegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const readPerfCalls = async (projectDir: string): Promise<ToolPerfCall[]> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(projectDir, PERF_FILE), "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed.calls)) return [];
    const calls: ToolPerfCall[] = [];
    for (const raw of parsed.calls) {
      if (!isRecord(raw) || typeof raw.tool !== "string" || raw.tool === "") continue;
      calls.push({
        at: nonNegative(raw.at),
        tool: raw.tool,
        durationMs: nonNegative(raw.durationMs),
        textChars: nonNegative(raw.textChars),
        images: nonNegative(raw.images),
      });
    }
    return calls;
  } catch {
    return [];
  }
};

export const recordToolPerf = async (
  projectDir: string,
  call: Omit<ToolPerfCall, "at">,
  now = Date.now(),
): Promise<void> => {
  const calls = await readPerfCalls(projectDir);
  calls.push({
    at: now,
    tool: call.tool,
    durationMs: Math.max(0, Math.round(call.durationMs)),
    textChars: Math.max(0, Math.round(call.textChars)),
    images: Math.max(0, Math.round(call.images)),
  });
  await atomicWriteJson(join(projectDir, PERF_FILE), {
    version: 1,
    calls: calls.slice(-PERF_LIMIT),
  });
};

export const readToolPerf = async (projectDir: string): Promise<ToolPerfSummary> => {
  const calls = await readPerfCalls(projectDir);
  const summary: ToolPerfSummary = {
    calls: calls.length,
    wallMs: 0,
    toolMs: 0,
    thinkMs: 0,
    textChars: 0,
    images: 0,
    byTool: {},
  };
  if (calls.length === 0) return summary;
  const firstAt = calls[0]?.at ?? 0;
  const lastAt = calls[calls.length - 1]?.at ?? 0;
  for (const call of calls) {
    summary.toolMs += call.durationMs;
    summary.textChars += call.textChars;
    summary.images += call.images;
    const entry = summary.byTool[call.tool] ?? { calls: 0, durationMs: 0, textChars: 0, images: 0 };
    entry.calls += 1;
    entry.durationMs += call.durationMs;
    entry.textChars += call.textChars;
    entry.images += call.images;
    summary.byTool[call.tool] = entry;
  }
  summary.wallMs = Math.max(0, lastAt - firstAt);
  summary.thinkMs = Math.max(0, summary.wallMs - summary.toolMs);
  return summary;
};
