/**
 * `uiStore.ts`：演示状态切换、画布帧与播放、导出进度、目录选择器、项目列表。
 *
 * 都是原型演示状态（后端还没有对应接口），但边界要守住：帧号夹紧、导出到 100% 收尾、切状态时的重置。
 */
import { describe, expect, test, vi } from "vitest";
import { DEMO_STATE_CONFIG, FRAMES, shortPath, useUiStore } from "./uiStore.ts";

const store = () => useUiStore.getState();

describe("uiStore", () => {
  describe("演示状态", () => {
    test("切状态：阶段 / 页签 / 标题 / 状态文案一起换", () => {
      store().setDemoState("drafts");
      expect(store().demoState).toBe("drafts");
      expect(store().tab).toBe("drafts");
      expect(store().title).toBe("咖啡新品上市页");
      expect(store().playing).toBe(false);
      expect(DEMO_STATE_CONFIG.drafts.stage).toBe(2);
    });

    test("drafts 态：草稿对比先展示推荐方向（没选过时用 a）", () => {
      store().pickDraft("c");
      store().setDemoState("drafts");
      expect(store().previewDraft).toBe("c");
    });

    test("切回 empty：画布帧回到 0", () => {
      store().setDemoState("preview");
      store().setFrame(4);
      store().setDemoState("empty");
      expect(store().frameIndex).toBe(0);
    });

    test("preview 态：画布强制回页面模式", () => {
      store().setCanvasMode("video");
      store().setDemoState("preview");
      expect(store().canvasMode).toBe("page");
    });
  });

  describe("画布帧与播放", () => {
    test("setFrame 夹在 [0, FRAMES-1]", () => {
      store().setFrame(-3);
      expect(store().frameIndex).toBe(0);
      store().setFrame(99);
      expect(store().frameIndex).toBe(FRAMES - 1);
      store().setFrame(2);
      expect(store().frameIndex).toBe(2);
    });

    test("播放到最后一帧自动停", () => {
      store().setFrame(FRAMES - 2);
      store().togglePlay();
      store().tickPlay();
      expect(store().frameIndex).toBe(FRAMES - 1);
      store().tickPlay();
      expect(store().playing).toBe(false);
      expect(store().frameIndex).toBe(FRAMES - 1);
    });

    test("在最后一帧点播放：从头开始", () => {
      store().setFrame(FRAMES - 1);
      store().togglePlay();
      expect(store().playing).toBe(true);
      expect(store().frameIndex).toBe(0);
    });

    test("暂停后再点继续；没在播时 tickPlay 不动", () => {
      store().setFrame(1);
      store().togglePlay();
      store().togglePlay();
      expect(store().playing).toBe(false);
      store().tickPlay();
      expect(store().frameIndex).toBe(1);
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
  });

  describe("导出进度", () => {
    test("每次 +4，到 100% 收成 done 并切到成片", () => {
      store().startExport();
      expect(store().exportPhase).toBe("busy");
      expect(store().tab).toBe("stage");

      for (let i = 0; i < 24; i++) store().tickExport();
      expect(store().exportProgress).toBe(96);
      store().tickExport();
      expect(store().exportPhase).toBe("done");
      expect(store().exportProgress).toBe(100);
      expect(store().canvasMode).toBe("video");
      expect(store().toast).toBe("导出完成 · index.mp4");
    });

    test("busy 时重复 start 不重置；非 busy 时 tick 无效", () => {
      store().startExport();
      store().tickExport();
      const progress = store().exportProgress;
      store().startExport();
      expect(store().exportProgress).toBe(progress);

      store().resetExport();
      store().tickExport();
      expect(store().exportProgress).toBe(0);
      expect(store().canvasMode).toBe("page");
    });

    test("finishExport 直接收尾", () => {
      store().finishExport();
      expect(store().exportPhase).toBe("done");
      expect(store().canvasMode).toBe("video");
    });
  });

  describe("目录选择器", () => {
    test("打开时从当前工作目录起步", () => {
      store().selectPicker();
      store().openPicker();
      expect(store().pickerOpen).toBe(true);
      expect(store().pickerPath).toBe(store().workCwd);
      expect(store().pickerCreateOpen).toBe(false);
    });

    test("navigatePicker：不存在的路径返回 false 并提示", () => {
      expect(store().navigatePicker("/nope")).toBe(false);
      expect(store().toast).toBe("原型演示：找不到 /nope");
      expect(store().navigatePicker("/Users")).toBe(true);
      expect(store().pickerPath).toBe("/Users");
    });

    test("createPickerDir：注册新节点、挂到父目录、进到新目录", () => {
      store().navigatePicker("/Users/wangruoxing/code");
      const created = store().createPickerDir("新项目");

      expect(created).toBe("/Users/wangruoxing/code/新项目");
      expect(store().pickerPath).toBe(created);
      expect(store().fs[created]).toEqual({ parent: "/Users/wangruoxing/code", dirs: [] });
      expect(store().fs["/Users/wangruoxing/code"]?.dirs.some((dir) => dir.name === "新项目")).toBe(true);
      expect(store().pickerCreateOpen).toBe(false);
      expect(store().toast).toBe("已创建 新项目");
    });

    test("createPickerDir：根目录下建目录", () => {
      store().navigatePicker("/");
      expect(store().createPickerDir("tmp2")).toBe("/tmp2");
    });

    test("createPickerDir：同名不重复挂", () => {
      store().navigatePicker("/Users/wangruoxing/code");
      store().createPickerDir("notes");
      const dirs = store().fs["/Users/wangruoxing/code"]?.dirs.filter((dir) => dir.name === "notes") ?? [];
      expect(dirs).toHaveLength(1);
    });

    test("selectPicker：保存工作目录并关掉选择器与引导", () => {
      store().navigatePicker("/Users/wangruoxing/Documents");
      store().openCwdGate();
      store().selectPicker();
      expect(store().workCwd).toBe("/Users/wangruoxing/Documents");
      expect(store().pickerOpen).toBe(false);
      expect(store().cwdGateOpen).toBe(false);
    });
  });

  describe("项目列表", () => {
    test("activateProject：只有被点的项目是 active / running", () => {
      store().activateProject("p3");
      const active = store().projects.filter((project) => project.active);
      expect(active.map((project) => project.id)).toEqual(["p3"]);
      expect(store().projects.find((project) => project.id === "p3")?.running).toBe(true);
    });

    test("archiveProject：移除并提示", () => {
      store().archiveProject("p2");
      expect(store().projects.some((project) => project.id === "p2")).toBe(false);
      expect(store().toast).toBe("项目已归档");
    });

    test("renameTitle：改标题并同步到列表第一项", () => {
      store().renameTitle("新品页 v2");
      expect(store().title).toBe("新品页 v2");
      expect(store().projects[0]?.title).toBe("新品页 v2");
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

    test("toggleSwitch：三个开关各自翻转并提示", () => {
      const before = store().expandThinking;
      store().toggleSwitch("expandThinking");
      expect(store().expandThinking).toBe(!before);
      expect(store().toast).toBe(`默认展开思考块：${!before ? "已开启" : "已关闭"}`);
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
  });

  test("shortPath：/Users/<name>/… → ~/…", () => {
    expect(shortPath("/Users/wangruoxing/code/flying-free")).toBe("~/code/flying-free");
    expect(shortPath("/etc/hosts")).toBe("/etc/hosts");
  });
});
