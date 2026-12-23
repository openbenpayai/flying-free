/**
 * 作品播放协议前端解析与工具函数：
 * - parsePlayerProtocol：校验运行时上报的协议，pages 模式规整为序号场景；
 * - videoScenesOf：成片章节（pages 按总时长等分）；
 * - formatTime / sceneIndexAt / sameProtocol。
 */
import { describe, expect, test } from "vitest";
import {
  EMPTY_PROTOCOL,
  formatTime,
  parsePlayerProtocol,
  sameProtocol,
  sceneIndexAt,
  videoScenesOf,
  type PlayerProtocol,
} from "./player.ts";

const TIMELINE: PlayerProtocol = {
  version: 2,
  mode: "timeline",
  durationMs: 20000,
  scenes: [
    { id: "a", name: "第一幕", startMs: 0, endMs: 10000, previewAtMs: 1000 },
    { id: "b", name: "第二幕", startMs: 10000, endMs: 20000, previewAtMs: 11000 },
  ],
  capabilities: { timeline: true, pages: false, interactive: false, reset: false },
  hasAudio: false,
};

describe("播放协议解析", () => {
  test("timeline 协议原样规整，非法输入返回 null", () => {
    expect(parsePlayerProtocol(null)).toBeNull();
    expect(parsePlayerProtocol("bad")).toBeNull();
    expect(parsePlayerProtocol({})).not.toBeNull();
    const parsed = parsePlayerProtocol({
      version: 2,
      mode: "timeline",
      durationMs: 20000,
      scenes: [{ id: "a", name: "开场", startMs: 0, endMs: 10000, previewAtMs: 1000 }],
      capabilities: { timeline: true, pages: false, interactive: false, reset: false },
      hasAudio: false,
    });
    expect(parsed).toEqual({
      version: 2,
      mode: "timeline",
      durationMs: 20000,
      scenes: [{ id: "a", name: "开场", startMs: 0, endMs: 10000, previewAtMs: 1000 }],
      capabilities: { timeline: true, pages: false, interactive: false, reset: false },
      hasAudio: false,
    });
    expect(sameProtocol(parsed as PlayerProtocol, TIMELINE)).toBe(false);
    expect(sameProtocol(TIMELINE, TIMELINE)).toBe(true);
  });

  test("pages 协议：忽略时长，场景按序规整", () => {
    const parsed = parsePlayerProtocol({
      version: 2,
      mode: "pages",
      durationMs: 999,
      scenes: [
        { id: "cover", name: "封面", startMs: 0, endMs: 0, previewAtMs: 0 },
        { id: "theory", name: "原理", startMs: 1, endMs: 1, previewAtMs: 1 },
        { id: "end" },
      ],
      capabilities: { timeline: false, pages: true, interactive: false, reset: false },
      hasAudio: false,
    }) as PlayerProtocol;
    expect(parsed.mode).toBe("pages");
    expect(parsed.durationMs).toBe(0);
    expect(parsed.scenes.map((scene) => scene.name)).toEqual(["封面", "原理", "第 3 幕"]);
    expect(parsed.scenes.map((scene) => scene.startMs)).toEqual([0, 1, 2]);
  });

  test("interactive 协议保留交互与重置能力", () => {
    const parsed = parsePlayerProtocol({
      version: 2,
      mode: "interactive",
      durationMs: 12000,
      scenes: [],
      capabilities: { timeline: true, pages: false, interactive: true, reset: true },
      hasAudio: false,
    }) as PlayerProtocol;
    expect(parsed.capabilities).toEqual({ timeline: true, pages: false, interactive: true, reset: true });
    expect(parsed.durationMs).toBe(12000);
  });

  test("成片章节：时间线沿用 scenes；分页按总时长等分", () => {
    expect(videoScenesOf(TIMELINE, 20000)).toEqual(TIMELINE.scenes);
    const pages: PlayerProtocol = {
      ...EMPTY_PROTOCOL,
      mode: "pages",
      scenes: [
        { id: "a", name: "封面", startMs: 0, endMs: 0, previewAtMs: 0 },
        { id: "b", name: "原理", startMs: 1, endMs: 1, previewAtMs: 1 },
        { id: "c", name: "结论", startMs: 2, endMs: 2, previewAtMs: 2 },
      ],
      capabilities: { timeline: false, pages: true, interactive: false, reset: false },
    };
    const chapters = videoScenesOf(pages, 9000);
    expect(chapters.map((scene) => [scene.startMs, scene.endMs])).toEqual([
      [0, 3000],
      [3000, 6000],
      [6000, 9000],
    ]);
    expect(videoScenesOf(pages, 0)).toEqual([]);
    expect(videoScenesOf(null, 9000)).toEqual([]);
  });

  test("时间格式化与当前幕定位", () => {
    expect(formatTime(0)).toBe("00:00");
    expect(formatTime(9650)).toBe("00:09");
    expect(formatTime(200000)).toBe("03:20");
    expect(sceneIndexAt(TIMELINE.scenes, 0)).toBe(0);
    expect(sceneIndexAt(TIMELINE.scenes, 9999)).toBe(0);
    expect(sceneIndexAt(TIMELINE.scenes, 10000)).toBe(1);
    expect(sceneIndexAt(TIMELINE.scenes, 20000)).toBe(1);
    expect(sceneIndexAt([], 100)).toBe(-1);
  });
});
