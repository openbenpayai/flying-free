import { describe, expect, test } from "vitest";
import { formatFrameClock, frameInfoText } from "./frame-info.ts";

describe("复制画面信息", () => {
  test("包含项目、场景、全局 / 场景局部时间、画幅、版本与指纹", () => {
    const text = frameInfoText({
      projectId: "potato",
      title: "20秒看懂土豆种植",
      revision: "r12",
      fingerprint: "abc123",
      width: 1920,
      height: 1080,
      specKey: "16x9-1080p",
      canvas: "16:9",
      mode: "timeline",
      timeMs: 5400,
      durationMs: 20000,
      scene: { id: "s2", name: "整地起垄", startMs: 4200, endMs: 8400 },
      hasAudio: true,
    });
    expect(text).toContain("项目：20秒看懂土豆种植 (potato)");
    expect(text).toContain("画面：整地起垄 [s2]");
    expect(text).toContain("全局时间：00:05.400（5400 ms） / 00:20.000");
    expect(text).toContain("场景内时间：00:01.200（1200 ms）");
    expect(text).toContain("画幅：16:9 · 1920×1080 · 16x9-1080p");
    expect(text).toContain("模式：时间线 · 有音频");
    expect(text).toContain("版本：r12");
    expect(text).toContain("指纹：abc123");
  });

  test("旧页面没有场景时降级为时间 / 画幅 / 版本", () => {
    const text = frameInfoText({
      projectId: "legacy",
      title: "旧作品",
      revision: "r1",
      width: 1080,
      height: 1920,
      canvas: "9:16",
      mode: "interactive",
      timeMs: 1200,
    });
    expect(text).toContain("画面：未声明场景");
    expect(text).toContain("全局时间：00:01.200（1200 ms）");
    expect(text).toContain("画幅：9:16 · 1080×1920");
    expect(text).toContain("版本：r1");
    expect(text).not.toContain("场景内时间");
  });

  test("时钟格式补零到毫秒", () => {
    expect(formatFrameClock(0)).toBe("00:00.000");
    expect(formatFrameClock(65_005)).toBe("01:05.005");
  });
});
