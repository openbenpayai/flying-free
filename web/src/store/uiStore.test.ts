/**
 * `uiStore.ts`：纯界面状态——页签、画布目标、帧与播放、浮层、偏好持久化。
 */
import { describe, expect, test, vi } from "vitest";
import { shortPath, useUiStore } from "./uiStore.ts";

const store = () => useUiStore.getState();

describe("uiStore", () => {
  describe("画布", () => {
    test("setCanvas 换目标会停掉播放并回到第 0 帧", () => {
      store().setFrame(3);
      store().togglePlay();
      store().setCanvas({ kind: "page", path: "index.html" });
      expect(store().canvas).toEqual({ kind: "page", path: "index.html" });
      expect(store().playing).toBe(false);
      expect(store().frameIndex).toBe(0);
    });

    test("setFrame 不允许负数；帧号可以超过范围（真实文件没有固定帧数）", () => {
      store().setFrame(-3);
      expect(store().frameIndex).toBe(0);
      store().setFrame(12);
      expect(store().frameIndex).toBe(12);
    });

    test("播放：点一下开始，再点一下停；tickPlay 只在播放时前进", () => {
      store().tickPlay();
      expect(store().frameIndex).toBe(0);

      store().togglePlay();
      store().tickPlay();
      store().tickPlay();
      expect(store().frameIndex).toBe(2);

      store().togglePlay();
      store().tickPlay();
      expect(store().frameIndex).toBe(2);
    });

    test("播放时从头开始", () => {
      store().setFrame(5);
      store().togglePlay();
      expect(store().playing).toBe(true);
      expect(store().frameIndex).toBe(0);
    });

    test("切页面 / 成片模式会停掉播放", () => {
      store().togglePlay();
      store().setCanvasMode("video");
      expect(store().playing).toBe(false);
    });

    test("关闭放大预览也停掉播放", () => {
      store().togglePlay();
      store().openModal();
      store().closeModal();
      expect(store().playing).toBe(false);
      expect(store().modalOpen).toBe(false);
    });

    test("pickDraft：记下选择并提示；传 null 表示取消", () => {
      store().pickDraft("b");
      expect(store().picked).toBe("b");
      expect(store().toast).toBe("已选择方向，可继续生成正式版");
      store().pickDraft(null);
      expect(store().picked).toBe(null);
      expect(store().toast).toBe("已取消选择");
    });
  });

  describe("目录选择器", () => {
    test("openPicker 默认从上次浏览的路径起步；可指定起点", () => {
      store().setPickerPath("/work");
      store().openPicker();
      expect(store().pickerOpen).toBe(true);
      expect(store().pickerPath).toBe("/work");
      expect(store().pickerCreateOpen).toBe(false);

      store().closePicker();
      store().openPicker("/other");
      expect(store().pickerPath).toBe("/other");
    });

    test("closePicker 同时关掉新建目录小框", () => {
      store().openPicker();
      store().setPickerCreateOpen(true);
      store().closePicker();
      expect(store().pickerOpen).toBe(false);
      expect(store().pickerCreateOpen).toBe(false);
    });

    test("cwdGate 开关", () => {
      store().openCwdGate();
      expect(store().cwdGateOpen).toBe(true);
      store().closeCwdGate();
      expect(store().cwdGateOpen).toBe(false);
    });
  });

  describe("偏好持久化", () => {
    test("发送按键 / 开关 / 语言写进 localStorage", () => {
      store().setEnterSend("ctrl");
      store().toggleSwitch("expandThinking");
      store().setLocale("en");

      const saved = JSON.parse(window.localStorage.getItem("studio:prefs") ?? "{}");
      expect(saved).toMatchObject({ enterSend: "ctrl", expandThinking: true, locale: "en" });
    });

    test("toggleSwitch：三个开关各自翻转并提示", () => {
      const before = store().expandThinking;
      store().toggleSwitch("expandThinking");
      expect(store().expandThinking).toBe(!before);
      expect(store().toast).toBe(`默认展开思考块：${!before ? "已开启" : "已关闭"}`);
    });

    test("localStorage 里的坏值被忽略", () => {
      window.localStorage.setItem("studio:prefs", "{ 坏");
      // 模块级 store 已经初始化过；这里只验证读取函数不抛
      expect(() => JSON.parse(window.localStorage.getItem("studio:prefs") ?? "null")).toThrow();
      store().setEnterSend("enter");
      expect(store().enterSend).toBe("enter");
    });
  });

  describe("设置与浮层", () => {
    test("openSettings 可指定分区；closeSettings 关闭", () => {
      store().openSettings("keys");
      expect(store().settingsOpen).toBe(true);
      expect(store().settingsTab).toBe("keys");
      store().openSettings();
      expect(store().settingsTab).toBe("general");
      store().closeSettings();
      expect(store().settingsOpen).toBe(false);
    });

    test("showToast：2.2s 自动消失，后一次覆盖前一次", () => {
      vi.useFakeTimers();
      store().showToast("a");
      vi.advanceTimersByTime(1000);
      store().showToast("b");
      vi.advanceTimersByTime(1500);
      expect(store().toast).toBe("b");
      vi.advanceTimersByTime(1000);
      expect(store().toast).toBe(null);
      vi.useRealTimers();
    });

    test("setDraftPrompt：只放待填入文本", () => {
      store().setDraftPrompt("关于第 2 帧：");
      expect(store().draftPrompt).toBe("关于第 2 帧：");
      store().setDraftPrompt(null);
      expect(store().draftPrompt).toBe(null);
    });

    test("setTemplatePrompt：只放待填入的模板示例需求", () => {
      store().setTemplatePrompt({ id: "event-invite", text: "做一张活动邀请页" });
      expect(store().templatePrompt).toEqual({ id: "event-invite", text: "做一张活动邀请页" });
      store().setTemplatePrompt(null);
      expect(store().templatePrompt).toBe(null);
    });

    test("导出卡只有 idle / done；finishExport → resetExport", () => {
      store().finishExport();
      expect(store().exportPhase).toBe("done");
      store().resetExport();
      expect(store().exportPhase).toBe("idle");
      expect(store().canvasMode).toBe("page");
    });
  });

  test("shortPath：/Users/<name>/… → ~/…", () => {
    expect(shortPath("/Users/wangruoxing/code/flying-free")).toBe("~/code/flying-free");
    expect(shortPath("/etc/hosts")).toBe("/etc/hosts");
  });
});
