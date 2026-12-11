/**
 * 配音工具 synth_voice（tool-design-v0 §3.3）：文本 → 音频文件，写进项目目录。
 * 目前只适配 MiniMax（设置页里列的第一项）；其它服务商给出明确的"暂不支持"，不静默失败。
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { abortError, resolveInside } from "./path-guard.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

const TIMEOUT_MS = 60_000;
const MAX_TEXT_CHARS = 5000;
const DEFAULT_VOICE = "female-shaonv";
const DEFAULT_MODEL = "speech-02-hd";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const detectTtsProvider = (url: string): "minimax" => {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(`TTS 地址不合法：${url}`);
  }
  if (host.endsWith("minimax.cn") || host.endsWith("minimaxi.com") || host.endsWith("minimax.io")) return "minimax";
  throw new Error(`暂不支持这个 TTS 服务（${host}）。目前只支持 MiniMax，请在「设置 › 密钥」换用。`);
};

export const buildMinimaxBody = (text: string, voice: string, speed: number) => ({
  model: DEFAULT_MODEL,
  text,
  stream: false,
  voice_setting: { voice_id: voice, speed, vol: 1, pitch: 0 },
  audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
});

/** MiniMax 返回 `data.audio`（十六进制）与 `base_resp.status_code`（0 = 成功）。 */
export const parseMinimaxResponse = (payload: unknown): Buffer => {
  if (!isRecord(payload)) throw new Error("TTS 返回了无法识别的内容");
  const base = isRecord(payload.base_resp) ? payload.base_resp : undefined;
  if (base && typeof base.status_code === "number" && base.status_code !== 0) {
    throw new Error(`TTS 失败（${base.status_code}）：${typeof base.status_msg === "string" ? base.status_msg : "未知错误"}`);
  }
  const data = isRecord(payload.data) ? payload.data : undefined;
  const hex = typeof data?.audio === "string" ? data.audio : "";
  if (!/^([0-9a-fA-F]{2})+$/.test(hex)) throw new Error("TTS 没有返回音频数据");
  return Buffer.from(hex, "hex");
};

const voiceParams = obj({
  text: str({ description: "要朗读的文字（≤ 5000 字）" }),
  path: str({ description: "输出文件，项目内相对路径，必须以 .mp3 结尾，如 assets/voice-1.mp3" }),
  voice: opt(str({ description: `音色 id，默认 ${DEFAULT_VOICE}` })),
  speed: opt(num({ description: "语速，0.5–2，默认 1", minimum: 0.5, maximum: 2 })),
});

export const synthVoiceTool = (deps: ToolDeps): StudioTool<typeof voiceParams> => ({
  name: "synth_voice",
  label: "合成配音",
  description: "把文字合成为 mp3 配音并写进项目目录。会消耗用户的 TTS 额度，只在需要配音时调用，别重复合成同一段。",
  parameters: voiceParams,
  async execute(_toolCallId, params, signal) {
    if (signal?.aborted) throw abortError();
    const text = params.text.trim();
    if (!text) throw new Error("text 不能为空");
    if (text.length > MAX_TEXT_CHARS) throw new Error(`文字太长（${text.length} 字），请按段拆分，每段 ≤ ${MAX_TEXT_CHARS} 字`);
    if (extname(params.path).toLowerCase() !== ".mp3") throw new Error("输出文件必须以 .mp3 结尾");
    const absolute = await resolveInside(deps.projectDir, params.path);

    const keys = (await deps.appKeys?.()) ?? {};
    if (!keys.ttsKey || !keys.ttsUrl) {
      throw new Error("TTS 还没配置：请用户在「设置 › 密钥」里填写 TTS 的地址和 key。");
    }
    detectTtsProvider(keys.ttsUrl);

    const doFetch = deps.net?.fetch ?? fetch;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const response = await doFetch(keys.ttsUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${keys.ttsKey}` },
      body: JSON.stringify(buildMinimaxBody(text, params.voice ?? DEFAULT_VOICE, params.speed ?? 1)),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
      throw new Error(`TTS 请求失败：HTTP ${response.status}${detail ? `：${detail}` : ""}`);
    }
    const audio = parseMinimaxResponse(await response.json().catch(() => undefined));

    await mkdir(dirname(absolute), { recursive: true });
    const temporary = `${absolute}.tmp-${Math.random().toString(36).slice(2)}`;
    await writeFile(temporary, audio);
    await rename(temporary, absolute);
    deps.bus.publish({ type: "project_changed" });
    return {
      content: [{ type: "text", text: `已合成配音 ${params.path}（${audio.length} 字节，${text.length} 字）` }],
      details: { path: params.path, bytes: audio.length, chars: text.length, format: "mp3" },
    };
  },
});
