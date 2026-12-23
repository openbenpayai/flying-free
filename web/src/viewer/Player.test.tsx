/**
 * 作品播放器（Viewer 作品页）交互测试：
 * - HTML 时间线：协议握手后自动播放、播放 / 暂停、拖动进度、上一幕 / 下一幕、分镜导航、倍速 / 循环；
 * - HTML 分页：上一页 / 下一页 + 页码 + 分页条；
 * - HTML 自由交互：重置；双能力页面 [自由交互] [自动演示] 切换；
 * - MP4 成片：统一控制栏（播放 / 进度 / 倍速 / 循环 / 静音 / 音量）+ 从页面协议取得的章节跳转。
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { json, stubFetch } from "../test/helpers.ts";
import type { ViewerProjectCard, ViewerState } from "./types.ts";
import { ViewerApp } from "./ViewerApp.tsx";
import type { PlayerProtocol } from "./player.ts";

const card = (patch: Partial<ViewerProjectCard> = {}): ViewerProjectCard => ({
  projectId: "potato",
  title: "20秒看懂土豆种植",
  updatedAt: Date.now() - 60_000,
  hasPage: true,
  hasVideo: false,
  draftCount: 0,
  format: "科普视频",
  durationSec: 20,
  canvas: "16:9",
  thumbnail: null,
  busy: null,
  ...patch,
});

const baseState = (patch: Partial<ViewerState> = {}): ViewerState => ({
  projectId: "potato",
  title: "20秒看懂土豆种植",
  brief: null,
  drafts: [],
  selectedDraft: null,
  research: null,
  page: "page.html",
  pageVersion: "p1",
  video: null,
  videoVersion: null,
  videoStale: false,
  cover: null,
  canvas: "16:9",
  declaredCanvas: "16:9",
  pageSize: { width: 1920, height: 1080 },
  videoSize: null,
  exports: [],
  exportError: null,
  width: 1920,
  height: 1080,
  durationSec: 20,
  files: [{ path: "page.html", name: "page.html", bytes: 1000, mtime: 1000 }],
  busy: null,
  revision: "r1",
  updatedAt: 1000,
  ...patch,
});

const mount = (state: ViewerState): void => {
  stubFetch((url) => {
    if (url.endsWith("/projects.json")) {
      return json({ projects: [card({ hasVideo: state.video !== null })] });
    }
    if (url.endsWith("/state")) return json(state);
    return new Response("not found", { status: 404 });
  });
  window.history.replaceState({}, "", "/view/k/potato/");
  let base = document.querySelector("base");
  if (!base) {
    base = document.createElement("base");
    document.head.appendChild(base);
  }
  base.setAttribute("href", "/view/k/");
  render(<ViewerApp pollMs={5} projectsPollMs={10} />);
};

const TIMELINE_PROTOCOL: PlayerProtocol = {
  version: 2,
  mode: "timeline",
  durationMs: 20000,
  scenes: [
    { id: "s1", name: "催芽切块", startMs: 0, endMs: 4200, previewAtMs: 1200 },
    { id: "s2", name: "整地起垄", startMs: 4200, endMs: 8400, previewAtMs: 5400 },
    { id: "s3", name: "播种覆土", startMs: 8400, endMs: 12600, previewAtMs: 9600 },
    { id: "s4", name: "出苗养护", startMs: 12600, endMs: 16800, previewAtMs: 13800 },
    { id: "s5", name: "要点总结", startMs: 16800, endMs: 20000, previewAtMs: 18000 },
  ],
  capabilities: { timeline: true, pages: false, interactive: false, reset: false },
  hasAudio: false,
};

const sendReady = (iframe: HTMLIFrameElement, protocol: PlayerProtocol): void => {
  const source = iframe.contentWindow;
  expect(source).not.toBeNull();
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { source, data: { source: "ff-player", type: "ready", protocol } }),
    );
  });
};

describe("作品播放器", () => {
  test("HTML 时间线：握手后出现播放器与分镜栏，可暂停、拖动、切幕、倍速、循环", async () => {
    mount(baseState());
    const frame = (await waitFor(() => {
      const node = document.getElementById("previewFrame") as HTMLIFrameElement | null;
      expect(node?.getAttribute("src")).toContain("/file/page.html");
      return node;
    })) as HTMLIFrameElement;
    // 协议到达前不显示播放控制栏
    expect(document.getElementById("playerDock")).toBeNull();

    const win = frame.contentWindow as Window & { postMessage: (message: unknown, target?: string) => void };
    // 记录 Viewer → iframe 的控制消息
    vi.spyOn(win, "postMessage");
    sendReady(frame, TIMELINE_PROTOCOL);

    await waitFor(() => expect(document.getElementById("playerDock")).not.toBeNull());
    // 自动演示开始：首帧 00:00 / 00:20，5 个分镜，第一幕高亮
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:00/);
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:20/);
    const strip = document.getElementById("sceneStrip") as HTMLElement;
    const sceneButtons = within(strip).getAllByRole("button");
    expect(sceneButtons.map((node) => node.textContent)).toEqual([
      "01催芽切块00:00",
      "02整地起垄00:04",
      "03播种覆土00:08",
      "04出苗养护00:12",
      "05要点总结00:16",
    ]);
    expect(sceneButtons[0]).toHaveClass("is-active");

    // 暂停后时钟停止，按钮切回「播放」
    const playBtn = document.getElementById("playerPlay") as HTMLButtonElement;
    expect(playBtn.getAttribute("aria-label")).toBe("暂停");
    await userEvent.setup().click(playBtn);
    expect(playBtn.getAttribute("aria-label")).toBe("播放");

    // 拖动进度条 → 发 seek 消息并更新时间 / 高亮
    const calls = () => (win.postMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const lastViewerMessage = () => {
      const list = calls().filter((args) => (args[0] as { source?: string })?.source === "ff-viewer");
      return list[list.length - 1]?.[0] as { type: string; ms?: number; index?: number } | undefined;
    };
    const seek = document.getElementById("playerSeek") as HTMLInputElement;
    fireEvent.change(seek, { target: { value: "9650" } });
    expect(lastViewerMessage()).toEqual({ source: "ff-viewer", type: "seek", ms: 9650 });
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:09/);
    expect(document.querySelector('[data-scene-index="2"]')).toHaveClass("is-active");

    // 点击分镜：seek 到该幕 previewAtMs
    await userEvent.setup().click(document.querySelector('[data-scene-index="3"]') as HTMLElement);
    expect(lastViewerMessage()).toEqual({ source: "ff-viewer", type: "seek", ms: 13800 });

    // 下一幕 / 上一幕
    await userEvent.setup().click(document.getElementById("playerNext") as HTMLButtonElement);
    expect(lastViewerMessage()).toEqual({ source: "ff-viewer", type: "seek", ms: 18000 });
    await userEvent.setup().click(document.getElementById("playerPrev") as HTMLButtonElement);
    expect(lastViewerMessage()).toEqual({ source: "ff-viewer", type: "seek", ms: 13800 });

    // 倍速 / 循环
    fireEvent.change(document.getElementById("playerRate") as HTMLSelectElement, { target: { value: "1.5" } });
    expect((document.getElementById("playerRate") as HTMLSelectElement).value).toBe("1.5");
    const loopBtn = document.getElementById("playerLoop") as HTMLButtonElement;
    expect(loopBtn).toHaveAttribute("aria-pressed", "false");
    await userEvent.setup().click(loopBtn);
    expect(loopBtn).toHaveAttribute("aria-pressed", "true");

    // 分镜栏可收起
    await userEvent.setup().click(document.getElementById("scenesToggle") as HTMLButtonElement);
    expect(document.getElementById("sceneStrip")).toBeNull();
    await userEvent.setup().click(document.getElementById("scenesToggle") as HTMLButtonElement);
    expect(document.getElementById("sceneStrip")).not.toBeNull();
  });

  test("HTML 分页：上一页 / 下一页 + 页码 + 分页条，不发 seek", async () => {
    mount(baseState());
    const frame = (await waitFor(() => {
      const node = document.getElementById("previewFrame") as HTMLIFrameElement | null;
      expect(node?.getAttribute("src")).toContain("/file/page.html");
      return node;
    })) as HTMLIFrameElement;
    const win = frame.contentWindow as Window & { postMessage: (message: unknown, target?: string) => void };
    vi.spyOn(win, "postMessage");
    const goCalls = () =>
      (win.postMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .map((args) => args[0] as { source?: string; type?: string; index?: number })
        .filter((message) => message?.source === "ff-viewer" && message.type === "goToScene");
    sendReady(frame, {
      version: 2,
      mode: "pages",
      durationMs: 0,
      scenes: [
        { id: "p1", name: "封面", startMs: 0, endMs: 0, previewAtMs: 0 },
        { id: "p2", name: "原理", startMs: 1, endMs: 1, previewAtMs: 1 },
        { id: "p3", name: "结论", startMs: 2, endMs: 2, previewAtMs: 2 },
      ],
      capabilities: { timeline: false, pages: true, interactive: false, reset: false },
      hasAudio: false,
    });
    await waitFor(() => expect(document.getElementById("playerDock")).not.toBeNull());
    // 初始定位到第一页
    await waitFor(() => expect(goCalls().at(-1)?.index).toBe(0));
    expect(document.getElementById("playerTime")?.textContent).toContain("第 1 / 3 页");
    expect(document.getElementById("playerPlay")).toBeNull();
    expect(document.getElementById("playerSeek")).toBeNull();
    expect(document.querySelectorAll("#sceneStrip .v-scene")).toHaveLength(3);

    await userEvent.setup().click(document.getElementById("playerNext") as HTMLButtonElement);
    expect(goCalls().at(-1)?.index).toBe(1);
    expect(document.getElementById("playerTime")?.textContent).toContain("第 2 / 3 页");
    expect(document.getElementById("playerNext")?.getAttribute("aria-label") ?? "").toBe("下一页");
    expect(document.querySelector('[data-scene-index="1"]')).toHaveClass("is-active");

    await userEvent.setup().click(document.querySelector('[data-scene-index="2"]') as HTMLElement);
    expect(goCalls().at(-1)?.index).toBe(2);
    expect(document.getElementById("playerTime")?.textContent).toContain("第 3 / 3 页");
    expect((document.getElementById("playerNext") as HTMLButtonElement).disabled).toBe(true);

    await userEvent.setup().click(document.getElementById("playerPrev") as HTMLButtonElement);
    expect(goCalls().at(-1)?.index).toBe(1);
  });

  test("HTML 自由交互：重置按钮；双能力页面可切换 [自由交互] [自动演示]", async () => {
    mount(baseState());
    const frame = (await waitFor(() => {
      const node = document.getElementById("previewFrame") as HTMLIFrameElement | null;
      expect(node?.getAttribute("src")).toContain("/file/page.html");
      return node;
    })) as HTMLIFrameElement;
    const win = frame.contentWindow as Window & { postMessage: (message: unknown, target?: string) => void };
    vi.spyOn(win, "postMessage");
    sendReady(frame, {
      version: 2,
      mode: "interactive",
      durationMs: 12000,
      scenes: [],
      capabilities: { timeline: false, pages: false, interactive: true, reset: true },
      hasAudio: false,
    });
    await waitFor(() => expect(document.getElementById("playerDock")).not.toBeNull());
    expect(document.getElementById("playerDock")?.textContent).toContain("自由交互");
    expect(document.getElementById("playerPlay")).toBeNull();
    const reset = document.getElementById("playerReset") as HTMLButtonElement;
    await userEvent.setup().click(reset);
    const sent = (win.postMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(
      (args) => args[0] as { source?: string; type?: string },
    );
    expect(sent.some((message) => message.source === "ff-viewer" && message.type === "reset")).toBe(true);
  });

  test("双能力页面：默认自由交互，可切到自动演示并播放", async () => {
    mount(baseState());
    const frame = (await waitFor(() => {
      const node = document.getElementById("previewFrame") as HTMLIFrameElement | null;
      expect(node?.getAttribute("src")).toContain("/file/page.html");
      return node;
    })) as HTMLIFrameElement;
    sendReady(frame, {
      version: 2,
      mode: "interactive",
      durationMs: 12000,
      scenes: [{ id: "s1", name: "演示", startMs: 0, endMs: 12000, previewAtMs: 600 }],
      capabilities: { timeline: true, pages: false, interactive: true, reset: true },
      hasAudio: false,
    });
    await waitFor(() => expect(document.getElementById("playerDock")).not.toBeNull());
    const pmode = document.querySelector(".v-pmode") as HTMLElement;
    expect(within(pmode).getByRole("button", { name: "自由交互" })).toHaveClass("is-active");
    expect(document.getElementById("playerPlay")).toBeNull();
    expect(document.getElementById("playerReset")).not.toBeNull();

    await userEvent.setup().click(within(pmode).getByRole("button", { name: "自动演示" }));
    await waitFor(() => expect(document.getElementById("playerPlay")).not.toBeNull());
    expect(within(pmode).getByRole("button", { name: "自动演示" })).toHaveClass("is-active");
    expect(document.getElementById("playerPlay")?.getAttribute("aria-label")).toBe("暂停");
    expect(document.getElementById("sceneStrip")).not.toBeNull();
    await userEvent.setup().click(document.getElementById("playerPlay") as HTMLButtonElement);
    expect(document.getElementById("playerPlay")?.getAttribute("aria-label")).toBe("播放");
  });

  test("HTML 时间线：播放控制、时钟 seek 与音频控制显式同步给页面运行时", async () => {
    mount(baseState());
    const frame = (await waitFor(() => {
      const node = document.getElementById("previewFrame") as HTMLIFrameElement | null;
      expect(node?.getAttribute("src")).toContain("/file/page.html");
      return node;
    })) as HTMLIFrameElement;
    const win = frame.contentWindow as Window & { postMessage: (message: unknown, target?: string) => void };
    vi.spyOn(win, "postMessage");
    sendReady(frame, { ...TIMELINE_PROTOCOL, hasAudio: true });
    await waitFor(() => expect(document.getElementById("playerDock")).not.toBeNull());

    type ViewerMessage = {
      source?: string;
      type?: string;
      ms?: number;
      clock?: boolean;
      value?: number;
      muted?: boolean;
    };
    const messages = (): ViewerMessage[] =>
      (win.postMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .map((args) => args[0] as ViewerMessage)
        .filter((message) => message?.source === "ff-viewer");
    const lastOf = (type: string): ViewerMessage | undefined =>
      messages().filter((message) => message.type === type).at(-1);

    await waitFor(() => expect(messages().some((message) => message.type === "play")).toBe(true));
    await waitFor(() =>
      expect(messages().some((message) => message.type === "seek" && message.clock === true)).toBe(true),
    );
    expect(messages().find((message) => message.type === "seek" && message.clock !== true)).toEqual({
      source: "ff-viewer",
      type: "seek",
      ms: 0,
    });

    await userEvent.setup().click(document.getElementById("playerPlay") as HTMLButtonElement);
    await waitFor(() => expect(lastOf("pause")).toEqual({ source: "ff-viewer", type: "pause" }));
    await userEvent.setup().click(document.getElementById("playerPlay") as HTMLButtonElement);
    await waitFor(() => expect(lastOf("play")).toEqual({ source: "ff-viewer", type: "play" }));

    fireEvent.change(document.getElementById("playerRate") as HTMLSelectElement, { target: { value: "1.5" } });
    await waitFor(() =>
      expect(lastOf("rate")).toEqual({ source: "ff-viewer", type: "rate", value: 1.5 }),
    );
    fireEvent.change(document.getElementById("playerVolume") as HTMLInputElement, { target: { value: "35" } });
    await waitFor(() =>
      expect(lastOf("volume")).toEqual({ source: "ff-viewer", type: "volume", value: 0.35 }),
    );
    await userEvent.setup().click(document.getElementById("playerMute") as HTMLButtonElement);
    await waitFor(() =>
      expect(lastOf("mute")).toEqual({ source: "ff-viewer", type: "mute", muted: true }),
    );

    fireEvent.change(document.getElementById("playerSeek") as HTMLInputElement, { target: { value: "9650" } });
    const manualSeeks = messages().filter((message) => message.type === "seek" && message.clock !== true);
    expect(manualSeeks.at(-1)).toEqual({ source: "ff-viewer", type: "seek", ms: 9650 });
  });

  test("MP4 成片：统一控制栏 + 从页面协议取得章节，跳转切换时间与高亮", async () => {
    mount(
      baseState({
        video: "potato.mp4",
        videoVersion: "v1",
        videoSize: { width: 1920, height: 1080 },
        exports: [
          {
            specKey: "16x9-1080p",
            ratio: "16:9",
            resolution: "1080p",
            label: "16:9 横屏 · 1080P",
            width: 1920,
            height: 1080,
            mp4: "potato.mp4",
            mp4Version: "v1",
            stale: false,
            bytes: 5000,
            durationMs: 20000,
            exportedAt: 1000,
          },
        ],
        files: [
          { path: "page.html", name: "page.html", bytes: 1000, mtime: 1000 },
          { path: "potato.mp4", name: "potato.mp4", bytes: 5000, mtime: 2000 },
        ],
      }),
    );
    await waitFor(() => expect(document.getElementById("previewVideo")).not.toBeNull());
    // 成片视图没有页面 iframe：挂一个隐藏的协议探测 iframe 取章节
    const probe = (await waitFor(() => {
      const node = document.querySelector('iframe[title="作品播放协议探测"]') as HTMLIFrameElement | null;
      expect(node).not.toBeNull();
      return node;
    })) as HTMLIFrameElement;
    // 没有协议时已有基础时间线控制
    expect(document.getElementById("playerDock")).not.toBeNull();
    expect(document.getElementById("playerPlay")).not.toBeNull();
    expect(document.getElementById("playerMute")).not.toBeNull();
    expect(document.getElementById("playerVolume")).not.toBeNull();
    expect(document.getElementById("sceneStrip")).toBeNull();

    sendReady(probe, TIMELINE_PROTOCOL);
    await waitFor(() => expect(document.getElementById("sceneStrip")).not.toBeNull());
    expect(document.querySelectorAll("#sceneStrip .v-scene")).toHaveLength(5);
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:00/);
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:20/);

    // 点击第 2 幕：时间跳到 00:04，第二幕高亮
    await userEvent.setup().click(document.querySelector('[data-scene-index="1"]') as HTMLElement);
    expect(document.getElementById("playerTime")?.textContent).toMatch(/00:04/);
    expect(document.querySelector('[data-scene-index="1"]')).toHaveClass("is-active");

    // 静音切换
    const mute = document.getElementById("playerMute") as HTMLButtonElement;
    expect(mute.getAttribute("aria-label")).toBe("静音");
    await userEvent.setup().click(mute);
    expect(mute.getAttribute("aria-label")).toBe("取消静音");
    // 倍速 / 循环可用
    fireEvent.change(document.getElementById("playerRate") as HTMLSelectElement, { target: { value: "2" } });
    expect((document.getElementById("playerRate") as HTMLSelectElement).value).toBe("2");
    const loop = document.getElementById("playerLoop") as HTMLButtonElement;
    await userEvent.setup().click(loop);
    expect(loop).toHaveAttribute("aria-pressed", "true");
  });
});
