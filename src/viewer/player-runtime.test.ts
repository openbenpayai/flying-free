/**
 * 作品播放运行时（注入作品 HTML 的小脚本）：
 * - 注入幂等、插在 </body> 前、不出现 </script> 闭合；
 * - 嵌入 Viewer 时上报播放协议（mode / durationMs / scenes / capabilities），响应 seek / goToScene / reset；
 * - 独立打开时挂出轻量播放栏并自动播放时间线；
 * - 导出 / 自检渲染环境（window.__FF_RENDER__）下什么都不做。
 */
import assert from "node:assert/strict";
import test from "node:test";
// @ts-ignore jsdom 没有随包类型声明
import { JSDOM } from "jsdom";
import { PLAYER_RUNTIME, injectPlayerRuntime } from "./player-runtime.ts";

test("注入播放运行时：只注入一次，插在 </body> 前，没有 body 闭合时追加", () => {
  const source = "<!doctype html><html><body><h1>Demo</h1></body></html>";
  const once = injectPlayerRuntime(source);
  assert.ok(once.includes('data-ff-player="1"'));
  assert.ok(once.indexOf('data-ff-player="1"') < once.lastIndexOf("</body>"));
  assert.equal(injectPlayerRuntime(once), once, "已注入过的不重复注入");

  const bare = injectPlayerRuntime("<h1>No body</h1>");
  assert.ok(bare.endsWith("</script>"));
  assert.ok(!/<\/script/i.test(PLAYER_RUNTIME), "运行时源码里不能出现 </script> 闭合");
  assert.doesNotThrow(() => new Function(PLAYER_RUNTIME));
});

const makeDom = (html: string, opts: { parent?: unknown; render?: boolean } = {}) => {
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "https://local.test/" });
  const win = dom.window as unknown as Record<string, unknown>;
  if (opts.render) win.__FF_RENDER__ = true;
  if (opts.parent !== undefined) {
    Object.defineProperty(dom.window, "parent", { configurable: true, value: opts.parent });
  }
  return dom;
};

const evalRuntime = (dom: { window: { eval(code: string): unknown } }): void => {
  dom.window.eval(PLAYER_RUNTIME);
};

test("独立打开：注入轻量播放栏、自动播放时间线，支持拖动与章节跳转", async () => {
  const dom = makeDom(`<!doctype html><html><body><div id="stage">scene</div></body></html>`);
  (dom.window as unknown as Record<string, unknown>).__ff = {
    meta: { width: 1920, height: 1080, durationMs: 20000 },
    mode: "timeline",
    scenes: [
      { id: "a", name: "第一幕", startMs: 0, endMs: 10000 },
      { id: "b", name: "第二幕", startMs: 10000, endMs: 20000 },
    ],
    seek: (ms: number) => {
      (dom.window as unknown as Record<string, number>).__lastT = ms;
    },
  };
  evalRuntime(dom);
  const doc = dom.window.document;
  const bar = doc.querySelector("[data-ff-player-bar]");
  assert.ok(bar, "独立打开应出现播放控制栏");
  const player = (dom.window as unknown as { __ffPlayer: Record<string, any> }).__ffPlayer;
  assert.equal(player.protocol().mode, "timeline");
  assert.equal(player.protocol().durationMs, 20000);
  assert.equal(player.protocol().scenes.length, 2);
  assert.equal(player.protocol().scenes[0].name, "第一幕");
  assert.ok(player.protocol().scenes[1].previewAtMs > 10000, "未声明 previewAtMs 时落在幕内");
  player.pause();
  player.seek(4200);
  assert.equal((dom.window as unknown as Record<string, number>).__lastT, 4200);
  player.goToScene(1);
  assert.equal((dom.window as unknown as Record<string, number>).__lastT, player.protocol().scenes[1].previewAtMs);
  assert.equal(bar.querySelectorAll("button").length >= 3, true, "上一幕 / 播放 / 下一幕");
  dom.window.close();
});

test("独立打开：自由交互页显示重置按钮；纯翻页作品显示翻页与页码", () => {
  const dom = makeDom(`<!doctype html><html><body><div id="p">page</div></body></html>`);
  let resetCalls = 0;
  let goToCalls: number[] = [];
  (dom.window as unknown as Record<string, unknown>).__ff = {
    mode: "pages",
    scenes: [
      { name: "封面", index: 0 },
      { name: "过程", index: 1 },
      { name: "结论", index: 2 },
    ].map((item) => ({ id: `p${item.index}`, name: item.name, startMs: item.index, endMs: item.index })),
    goToScene: (id: string, index: number) => {
      goToCalls.push(index);
    },
    reset: () => {
      resetCalls += 1;
    },
  };
  evalRuntime(dom);
  const doc = dom.window.document;
  const bar = doc.querySelector("[data-ff-player-bar]");
  assert.ok(bar);
  const buttons = Array.from(bar!.querySelectorAll("button")).map((node) => (node as { textContent: string | null }).textContent);
  assert.ok(buttons.includes("上一页") && buttons.includes("下一页"));
  assert.ok(!buttons.includes("播放"), "翻页模式没有时间线播放");
  assert.ok(bar!.textContent?.includes("1 / 3"));
  const next = Array.from(bar!.querySelectorAll("button")).find((node) => (node as { textContent: string | null }).textContent === "下一页") as { click(): void };
  next.click();
  assert.deepEqual(goToCalls, [1]);
  assert.ok(bar!.textContent?.includes("2 / 3"));
  const reset = Array.from(bar!.querySelectorAll("button")).find((node) => (node as { textContent: string | null }).textContent === "重置") as { click(): void };
  reset.click();
  assert.ok(resetCalls >= 1);
  dom.window.close();
});

test("导出渲染环境（__FF_RENDER__）：不挂控制栏、不启动播放", () => {
  const dom = makeDom(`<!doctype html><html><body><div>render</div></body></html>`, { render: true });
  (dom.window as unknown as Record<string, unknown>).__ff = {
    meta: { durationMs: 5000 },
    seek: () => undefined,
  };
  evalRuntime(dom);
  assert.equal(dom.window.document.querySelector("[data-ff-player-bar]"), null);
  assert.equal((dom.window as unknown as Record<string, unknown>).__ffPlayer, undefined);
  dom.window.close();
});

test("嵌入 Viewer：上报播放协议并响应 seek / goToScene / reset", () => {
  const posted: unknown[] = [];
  const fakeParent = {
    postMessage: (message: unknown) => {
      posted.push(message);
    },
  };
  const dom = makeDom(`<!doctype html><html><body><div id="stage">embedded</div></body></html>`, {
    parent: fakeParent,
  });
  let lastT = -1;
  (dom.window as unknown as Record<string, unknown>).__ff = {
    meta: { width: 1920, height: 1080, durationMs: 12000 },
    mode: "timeline",
    scenes: [{ id: "s1", name: "开场", startMs: 0, endMs: 6000 }],
    seek: (ms: number) => {
      lastT = ms;
    },
  };
  evalRuntime(dom);
  const ready = posted.find((item) => (item as { type?: string }).type === "ready") as
    | { source: string; protocol: { mode: string; durationMs: number; scenes: Array<{ name: string }> } }
    | undefined;
  assert.ok(ready, "应上报 ready + protocol");
  assert.equal(ready.source, "ff-player");
  assert.equal(ready.protocol.mode, "timeline");
  assert.equal(ready.protocol.durationMs, 12000);
  assert.equal(ready.protocol.scenes[0]?.name, "开场");
  assert.equal(dom.window.document.querySelector("[data-ff-player-bar]"), null, "嵌入时不挂独立控制栏");

  const dispatch = (data: unknown): void => {
    const event = new dom.window.Event("message");
    Object.defineProperty(event, "data", { value: data });
    Object.defineProperty(event, "source", { value: fakeParent });
    dom.window.dispatchEvent(event);
  };
  dispatch({ source: "ff-viewer", type: "seek", ms: 4321 });
  assert.equal(lastT, 4321);
  dispatch({ source: "ff-viewer", type: "goToScene", index: 0 });
  assert.equal(lastT, 500, "goToScene 在未实现时退回 scene.previewAtMs（默认 = start + min(500, 30% 时长)）");
  dom.window.close();
});

class FakeAudio {
  preload = "";
  src = "";
  playbackRate = 1;
  muted = false;
  volume = 0;
  paused = true;
  playCalls = 0;
  pauseCalls = 0;
  timeWrites = 0;
  private timeSeconds = 0;
  private readonly listeners = new Map<string, Array<() => void>>();

  get currentTime(): number {
    return this.timeSeconds;
  }

  set currentTime(value: number) {
    this.timeWrites += 1;
    this.timeSeconds = value;
  }

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }

}

const installFakeAudio = (dom: ReturnType<typeof makeDom>): FakeAudio[] => {
  const instances: FakeAudio[] = [];
  class TrackedAudio extends FakeAudio {
    constructor() {
      super();
      instances.push(this);
    }
  }
  (dom.window as unknown as Record<string, unknown>).Audio = TrackedAudio;
  return instances;
};

test("嵌入 Viewer：旁白 / 配乐 / 音效跟随播放、暂停、倍速、音量与手动 seek", () => {
  const posted: unknown[] = [];
  const fakeParent = {
    postMessage: (message: unknown) => {
      posted.push(message);
    },
  };
  const dom = makeDom(`<!doctype html><html><body><div id="stage">audio</div></body></html>`, {
    parent: fakeParent,
  });
  const tracks = installFakeAudio(dom);
  let lastT = -1;
  (dom.window as unknown as Record<string, unknown>).__ff = {
    meta: {
      durationMs: 10_000,
      audio: {
        voice: [{ path: "assets/voice.mp3", startMs: 1000, durationMs: 5000, gainDb: 0 }],
        music: { path: "assets/music.mp3", gainDb: -12, duckDb: -8 },
        sounds: [{ path: "assets/whoosh.mp3", startMs: 3000, durationMs: 2000, gainDb: -3 }],
      },
    },
    mode: "timeline",
    seek: (ms: number) => {
      lastT = ms;
    },
  };
  evalRuntime(dom);
  const player = (dom.window as unknown as {
    __ffPlayer: {
      protocol(): { hasAudio: boolean; durationMs: number };
      setRate(value: number): void;
    };
  }).__ffPlayer;
  assert.equal(player.protocol().hasAudio, true, "只有 sound 时也算有音频");
  assert.equal(tracks.length, 3);

  const dispatch = (data: unknown): void => {
    const event = new dom.window.Event("message");
    Object.defineProperty(event, "data", { value: data });
    Object.defineProperty(event, "source", { value: fakeParent });
    dom.window.dispatchEvent(event);
  };

  dispatch({ source: "ff-viewer", type: "play" });
  assert.ok((tracks[1]?.playCalls ?? 0) >= 1, "play 应启动当前时间点有效的配乐");
  const pausesBeforeSeek = tracks.map((track) => track.pauseCalls);
  dispatch({ source: "ff-viewer", type: "seek", ms: 4000 });
  assert.equal(lastT, 4000);
  assert.ok(tracks.every((track) => track.playCalls >= 1), "seek 到 4 秒后三条音轨都处于有效区间");
  assert.deepEqual(
    tracks.map((track) => track.pauseCalls),
    pausesBeforeSeek,
    "seek 不应偷偷暂停正在播放的音频",
  );
  assert.equal(tracks[0]?.currentTime, 3, "旁白 4000ms - startMs 1000ms = 3s");

  const voiceWrites = tracks[0]?.timeWrites ?? 0;
  tracks[0]!.currentTime = 3.02;
  dispatch({ source: "ff-viewer", type: "seek", ms: 4020, clock: true });
  assert.equal(tracks[0]?.timeWrites, voiceWrites + 1, "时钟更新不强制重排 currentTime");
  assert.equal(tracks[0]?.currentTime, 3.02);

  dispatch({ source: "ff-viewer", type: "seek", ms: 4020, clock: false });
  assert.equal(tracks[0]?.timeWrites, voiceWrites + 2, "手动 seek 会强制重定位音频");
  assert.equal(tracks[0]?.currentTime, 3.02);

  dispatch({ source: "ff-viewer", type: "rate", value: 1.5 });
  assert.ok(tracks.every((track) => track.playbackRate === 1.5));
  player.setRate(9);
  assert.ok(tracks.every((track) => track.playbackRate === 4), "倍速上限 4x");

  dispatch({ source: "ff-viewer", type: "volume", value: 0.4 });
  dispatch({ source: "ff-viewer", type: "mute", muted: true });
  assert.ok(tracks.every((track) => track.muted));

  dispatch({ source: "ff-viewer", type: "pause" });
  assert.ok(tracks.every((track) => track.paused && track.pauseCalls >= 1));
  dom.window.close();
});
