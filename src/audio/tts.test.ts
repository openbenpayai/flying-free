import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { synthesizeVoice } from "./tts.ts";

const testMinimaxKey = "unit-test-key";

const projectWithTools = async (): Promise<{ projectDir: string; env: NodeJS.ProcessEnv }> => {
  const root = await mkdtemp(join(tmpdir(), "ff-voice-"));
  const projectDir = join(root, "demo");
  await mkdir(projectDir, { recursive: true });
  const ffmpeg = join(root, "ffmpeg");
  const ffprobe = join(root, "ffprobe");
  await writeFile(ffmpeg, "");
  await writeFile(ffprobe, "");
  return { projectDir, env: { FF_FFMPEG_PATH: ffmpeg, FF_FFPROBE_PATH: ffprobe, FLYING_FREE_TTS_FALLBACK: "0" } };
};

test("旁白：默认 Edge，按真实时长排时间轴，未变化时复用，按 id 只重做一句", async () => {
  const { projectDir, env } = await projectWithTools();
  const calls: string[] = [];
  const durations = new Map([
    ["voice-intro", 1000],
    ["voice-detail", 1500],
  ]);
  const runtime = {
    synthesizeEdge: async (request: { text: string }) => {
      calls.push(request.text);
      return Buffer.from(`audio:${request.text}`);
    },
    probeDuration: async (_ffprobe: string, file: string) => {
      const id = file.includes("voice-intro") ? "voice-intro" : "voice-detail";
      return durations.get(id) ?? 1000;
    },
  };

  const first = await synthesizeVoice({
    projectDir,
    segments: [
      { id: "intro", text: "同样是 F-35，为什么要造三个版本？" },
      { id: "detail", text: "借助升力风扇，B 型甚至能垂直降落。" },
    ],
    gapMs: 120,
    normalize: false,
    env,
    runtime,
  });
  assert.deepEqual(first.generated, ["intro", "detail"]);
  assert.equal(first.segments[0]?.engine, "edge");
  assert.equal(first.segments[0]?.voice, "zh-CN-YunxiNeural");
  assert.equal(first.segments[0]?.rate, 0.95);
  assert.equal(first.segments[0]?.startMs, 0);
  assert.equal(first.segments[0]?.endMs, 1000);
  assert.equal(first.segments[1]?.startMs, 1120);
  assert.equal(first.segments[1]?.endMs, 2620);

  const manifest = JSON.parse(await readFile(join(projectDir, "assets", "narration.json"), "utf8")) as {
    segments: Array<{ id: string; file: string; startMs: number }>;
  };
  assert.equal(manifest.segments.length, 2);
  assert.equal(manifest.segments[1]?.file, "assets/voice-detail.mp3");

  const second = await synthesizeVoice({
    projectDir,
    segments: [
      { id: "intro", text: "同样是 F-35，为什么要造三个版本？" },
      { id: "detail", text: "借助升力风扇，B 型甚至能垂直降落。" },
    ],
    gapMs: 120,
    normalize: false,
    env,
    runtime,
  });
  assert.deepEqual(second.generated, []);
  assert.deepEqual(second.cached, ["intro", "detail"]);
  assert.equal(calls.length, 2);
  const assetsAfterReuse = JSON.parse(
    await readFile(join(projectDir, "assets", "manifest.json"), "utf8"),
  ) as { assets: Array<{ id: string; durationMs?: number }> };
  assert.deepEqual(assetsAfterReuse.assets.map((item) => item.id), ["voice-intro", "voice-detail"]);
  assert.deepEqual(assetsAfterReuse.assets.map((item) => item.durationMs), [1000, 1500]);

  durations.set("voice-detail", 1800);
  const replaced = await synthesizeVoice({
    projectDir,
    segments: [{ id: "detail", text: "借助升力风扇，B 型甚至可以垂直降落。" }],
    gapMs: 120,
    normalize: false,
    env,
    runtime,
  });
  assert.deepEqual(replaced.generated, ["detail"]);
  assert.deepEqual(replaced.cached, []);
  assert.equal(replaced.segments.length, 2);
  assert.equal(replaced.segments[0]?.startMs, 0);
  assert.equal(replaced.segments[1]?.startMs, 1120);
  assert.equal(replaced.segments[1]?.endMs, 2920);
  assert.equal(calls.length, 3);
  const assetsAfterReplace = JSON.parse(
    await readFile(join(projectDir, "assets", "manifest.json"), "utf8"),
  ) as { assets: Array<{ id: string; durationMs?: number }> };
  assert.deepEqual(assetsAfterReplace.assets.map((item) => item.id), ["voice-intro", "voice-detail"]);
  assert.equal(assetsAfterReplace.assets.find((item) => item.id === "voice-detail")?.durationMs, 1800);
});

test("旁白：超长 segment id 不传入素材 id，改由管理器从路径派生", async () => {
  const { projectDir, env } = await projectWithTools();
  const segmentId = "segment-".repeat(10);
  const result = await synthesizeVoice({
    projectDir,
    segments: [{ id: segmentId, text: "超长 id 测试" }],
    normalize: false,
    env,
    runtime: {
      synthesizeEdge: async () => Buffer.from("audio"),
      probeDuration: async () => 800,
    },
  });
  assert.equal(result.segments[0]?.id.length, 64);
  const manifest = JSON.parse(await readFile(join(projectDir, "assets", "manifest.json"), "utf8")) as {
    assets: Array<{ id: string; durationMs?: number }>;
  };
  assert.equal(manifest.assets.length, 1);
  assert.ok((manifest.assets[0]?.id.length ?? 0) <= 64);
  assert.equal(manifest.assets[0]?.durationMs, 800);
});

test("MiniMax：使用环境变量密钥，按 API 结构发送参数并解码 hex 音频", async () => {
  const { projectDir, env } = await projectWithTools();
  const audio = Buffer.from([0xff, 0xf3, 0x44, 0x00, 0x01]);
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const result = await synthesizeVoice({
    projectDir,
    segments: [{ id: "minimax", text: "同一平台，适应不同战场。" }],
    engine: "minimax",
    voice: "male-qn-jingying",
    rate: 0.9,
    pitch: -1,
    volume: 0.8,
    emotion: "calm",
    normalize: false,
    fallback: false,
    env: { ...env, MINIMAX_API_KEY: testMinimaxKey, MINIMAX_GROUP_ID: "group-1" },
    runtime: {
      fetch: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(JSON.stringify({ data: { audio: audio.toString("hex") }, base_resp: { status_code: 0 } }));
      },
      probeDuration: async () => 1234,
    },
  });

  assert.match(seenUrl, /GroupId=group-1/);
  assert.equal((seenInit?.headers as Record<string, string>).Authorization, `Bearer ${testMinimaxKey}`);
  const body = JSON.parse(String(seenInit?.body)) as {
    model: string;
    text: string;
    voice_setting: { voice_id: string; speed: number; pitch: number; emotion: string };
  };
  assert.equal(body.model, "speech-02-hd");
  assert.equal(body.text, "同一平台，适应不同战场。");
  assert.deepEqual(
    { voice: body.voice_setting.voice_id, speed: body.voice_setting.speed, pitch: body.voice_setting.pitch, emotion: body.voice_setting.emotion },
    { voice: "male-qn-jingying", speed: 0.9, pitch: -1, emotion: "calm" },
  );
  assert.equal(result.segments[0]?.engine, "minimax");
  assert.equal((await readFile(join(projectDir, "assets", "voice-minimax.mp3"))).length, audio.length);
});

test("豆包语音：按兼容 v1 接口发送参数并解码 base64 音频", async () => {
  const { projectDir, env } = await projectWithTools();
  const audio = Buffer.from([0xff, 0xf3, 0x44, 0x00, 0x02]);
  let seenInit: RequestInit | undefined;
  const result = await synthesizeVoice({
    projectDir,
    segments: [{ id: "doubao", text: "三型共用同一个平台。" }],
    engine: "doubao",
    normalize: false,
    fallback: false,
    env: { ...env, DOUBAO_TTS_APP_ID: "app", DOUBAO_TTS_ACCESS_TOKEN: "token" },
    runtime: {
      fetch: async (_input, init) => {
        seenInit = init;
        return new Response(JSON.stringify({ code: 3000, message: "Success", data: audio.toString("base64") }));
      },
      probeDuration: async () => 900,
    },
  });

  assert.equal((seenInit?.headers as Record<string, string>).Authorization, "Bearer;token");
  const body = JSON.parse(String(seenInit?.body)) as {
    app: { appid: string; token: string; cluster: string };
    audio: { voice_type: string; encoding: string };
    request: { text: string };
  };
  assert.equal(body.app.appid, "app");
  assert.equal(body.app.cluster, "volcano_tts");
  assert.equal(body.audio.voice_type, "zh_male_wennuanahu_moon_bigtts");
  assert.equal(body.audio.encoding, "mp3");
  assert.equal(body.request.text, "三型共用同一个平台。");
  assert.equal(result.segments[0]?.engine, "doubao");
  assert.equal((await readFile(join(projectDir, "assets", "voice-doubao.mp3"))).length, audio.length);
});
