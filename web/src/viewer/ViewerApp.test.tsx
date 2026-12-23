/**
 * 作品空间（React Viewer）交互测试：
 * - 布局：顶部导航 + 左侧最近项目 + 作品预览；顶部只保留作品目录与设置（无主题快捷按钮），没有画布工具栏，简介 / 刷新 / 全屏浮在预览区右上角；
 * - 规格下拉（比例 × 分辨率）实时切换预览与尺寸；导出 MP4 主操作、下载 HTML 次级操作；
 * - 导出按钮状态：导出 MP4 → 导出中 NN% → 下载 MP4；切换规格 / 页面改动后重新显示导出；
 * - 竖屏成片按真实宽高（1080×1920）居中展示，不套 16:9；
 * - 不展示历史版本；文件抽屉列出项目全部文件（交付文件 / 设计方案 / 其他文件 / 参考资料）；
 * - 多方案才出现「方案对比」；
 * - 设置只保留 外观 / 作品存储 / 关于；根页面自动进入最近项目。
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { json, stubFetch } from "../test/helpers.ts";
import type { ProjectsPayload, ViewerAppInfo, ViewerExport, ViewerProjectCard, ViewerState } from "./types.ts";
import { ViewerApp } from "./ViewerApp.tsx";

const APP_INFO: ViewerAppInfo = { version: "0.1.1", workCwd: "/home/me/flying-free", workDirLabel: "~/flying-free" };

const draft = (id: string, name: string): ViewerState["drafts"][number] => ({
  id,
  name,
  description: `${name} 方向`,
  file: `drafts/${id}.html`,
});

const exportOf = (patch: Partial<ViewerExport> = {}): ViewerExport => ({
  specKey: "16x9-1080p",
  ratio: "16:9",
  resolution: "1080p",
  label: "16:9 横屏 · 1080P",
  width: 1920,
  height: 1080,
  mp4: "earth.mp4",
  mp4Version: "v1",
  stale: false,
  bytes: 5000,
  durationMs: 20000,
  exportedAt: 1000,
  ...patch,
});

const baseState = (patch: Partial<ViewerState> = {}): ViewerState => ({
  projectId: "earth",
  title: "地球有多重？",
  brief: {
    title: "地球有多重？",
    summary: "用 81 个月球对比与引力称重解释地球质量。",
    audience: "全年龄科普",
    format: "科普视频",
    canvas: "16:9",
    durationSec: 20,
    requirements: ["地球与月球质量对比"],
  },
  drafts: [],
  selectedDraft: null,
  research: null,
  page: null,
  pageVersion: null,
  video: null,
  videoVersion: null,
  videoStale: false,
  cover: null,
  canvas: "16:9",
  declaredCanvas: "16:9",
  pageSize: null,
  videoSize: null,
  exports: [],
  exportError: null,
  width: 1920,
  height: 1080,
  durationSec: 20,
  files: [],
  busy: null,
  revision: "r1",
  updatedAt: 1000,
  ...patch,
});

const card = (patch: Partial<ViewerProjectCard> = {}): ViewerProjectCard => ({
  projectId: "earth",
  title: "地球有多重？",
  updatedAt: Date.now() - 60_000,
  hasPage: false,
  hasVideo: false,
  draftCount: 0,
  format: "科普视频",
  durationSec: 20,
  canvas: "16:9",
  thumbnail: null,
  busy: null,
  ...patch,
});

interface Backend {
  setState: (next: ViewerState) => void;
  setProjects: (next: ViewerProjectCard[]) => void;
  state: () => ViewerState;
  exportRequests: { url: string; body: unknown }[];
  setExportHandler: (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) => void;
}

const mountBackend = (state: ViewerState, projects: ViewerProjectCard[]): Backend => {
  let current = state;
  let currentProjects = projects;
  const exportRequests: { url: string; body: unknown }[] = [];
  let exportHandler: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    json({ accepted: true, specKey: "16x9-1080p", ratio: "16:9", resolution: "1080p", width: 1920, height: 1080, output: "earth.mp4" }, 202);
  stubFetch((url, init) => {
    if (url.endsWith("/projects.json")) {
      return json({ projects: currentProjects, app: APP_INFO } satisfies ProjectsPayload);
    }
    if (url.endsWith("/export")) {
      exportRequests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return exportHandler(url, init);
    }
    if (url.endsWith("/state")) return json(current);
    return new Response("not found", { status: 404 });
  });
  return {
    setState: (next) => {
      current = next;
    },
    setProjects: (next) => {
      currentProjects = next;
    },
    state: () => current,
    exportRequests,
    setExportHandler: (handler) => {
      exportHandler = handler;
    },
  };
};

const useLocation = (projectId: string | null): void => {
  window.history.replaceState({}, "", projectId ? `/view/k/${projectId}/` : "/view/k/");
  let base = document.querySelector("base");
  if (!base) {
    base = document.createElement("base");
    document.head.appendChild(base);
  }
  base.setAttribute("href", "/view/k/");
};

const renderViewer = (projectId: string | null = "earth") => {
  useLocation(projectId);
  return render(<ViewerApp pollMs={5} projectsPollMs={10} />);
};

const stage = (): HTMLElement => document.getElementById("stageFrame") as HTMLElement;

describe("作品空间 Viewer", () => {
  test("布局：顶部导航 + 左侧最近项目 + 中央画布；没有新建项目、聊天输入或工作流页签", async () => {
    mountBackend(baseState(), [card({ draftCount: 2 }), card({ projectId: "solar", title: "太阳系", hasVideo: true })]);
    renderViewer();

    await screen.findByRole("heading", { name: "地球有多重？" });
    expect(screen.getByText("作品空间")).toBeInTheDocument();
    expect(document.querySelector(".topbar")?.textContent).toContain("工作区");
    expect(screen.getByRole("button", { name: /作品目录/ })).toHaveTextContent("~/flying-free");

    // 顶部保持克制：去掉主题快捷切换（外观在设置里选），设置使用齿轮图标
    expect(document.getElementById("themeBtn")).toBeNull();
    expect(screen.queryByRole("button", { name: /切换.*(深色|浅色|主题)/ })).not.toBeInTheDocument();
    const settingsBtn = screen.getByRole("button", { name: /设置/ });
    expect(settingsBtn.id).toBe("settingsBtn");
    expect(settingsBtn.querySelector("svg")).toBeInTheDocument();
    const topActions = document.querySelector(".top-actions");
    expect(topActions?.querySelectorAll("button")).toHaveLength(2);

    // 左侧项目列表：搜索 + 最近项目
    const rail = screen.getByLabelText("最近项目");
    expect(within(rail).getByPlaceholderText("搜索项目")).toBeInTheDocument();
    expect(within(rail).getByText("地球有多重？")).toBeInTheDocument();
    expect(within(rail).getByText("太阳系")).toBeInTheDocument();
    await within(rail).findByText("已同步");

    // 搜索过滤
    await userEvent.setup().type(within(rail).getByPlaceholderText("搜索项目"), "太阳");
    expect(within(rail).queryByText("地球有多重？")).not.toBeInTheDocument();
    expect(within(rail).getByText("太阳系")).toBeInTheDocument();

    // 不再有新建项目 / 聊天输入 / 工作流页签 / 模型状态
    expect(screen.queryByText("新建项目")).not.toBeInTheDocument();
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("[contenteditable]")).toBeNull();
    expect(screen.queryByText("内容生成实验室")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).toBeNull();

    // 没有整条「画布」工具栏；简介 / 刷新 / 全屏浮在预览区右上角
    expect(document.querySelector(".v-toolbar")).toBeNull();
    expect(screen.queryByText("画布")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "简介" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全屏" })).toBeInTheDocument();
    // 比例 / 分辨率是可操作的下拉控件
    expect((screen.getByLabelText("画面比例") as HTMLSelectElement).value).toBe("16:9");
    expect((screen.getByLabelText("分辨率") as HTMLSelectElement).value).toBe("1080p");
  });

  test("竖屏成片按真实 1080×1920 展示，不套 16:9", async () => {
    mountBackend(
      baseState({
        title: "太阳系·竖屏交互星图",
        video: "solar.mp4",
        videoVersion: "v1",
        videoStale: false,
        canvas: "9:16",
        declaredCanvas: "16:9",
        videoSize: { width: 1080, height: 1920 },
        width: 1080,
        height: 1920,
        exports: [
          exportOf({
            specKey: "9x16-1080p",
            ratio: "9:16",
            resolution: "1080p",
            label: "9:16 竖屏 · 1080P",
            width: 1080,
            height: 1920,
            mp4: "solar.mp4",
            mp4Version: "v1",
          }),
        ],
        files: [{ path: "solar.mp4", name: "solar.mp4", bytes: 5000, mtime: 3000 }],
      }),
      [card({ projectId: "earth", title: "太阳系·竖屏交互星图", hasVideo: true })],
    );
    renderViewer();

    const frame = await waitFor(() => {
      const element = stage();
      expect(element).not.toBeNull();
      return element;
    });
    expect(frame.style.aspectRatio).toBe("1080 / 1920");
    expect((screen.getByLabelText("画面比例") as HTMLSelectElement).value).toBe("9:16");
    expect((screen.getByLabelText("分辨率") as HTMLSelectElement).value).toBe("1080p");
    expect(document.querySelector(".v-meta-size")?.textContent).toBe("1080×1920");
    const video = frame.querySelector("video");
    expect(video?.getAttribute("src")).toContain("/view/k/earth/file/solar.mp4");
    expect(screen.getByRole("link", { name: "↓ 下载 MP4" }).getAttribute("href")).toContain("download=1");
  });

  test("成片过期：默认看最新页面并提示旧成片，可切到上次成片；首次导出自动切到成片", async () => {
    const backend = mountBackend(
      baseState({
        page: "page.html",
        pageVersion: "p2",
        video: "earth.mp4",
        videoVersion: "v-old",
        videoStale: true,
        cover: "cover.jpg",
        pageSize: { width: 1920, height: 1080 },
        videoSize: { width: 1080, height: 1920 },
        canvas: "9:16",
        exports: [
          exportOf({
            specKey: "9x16-1080p",
            ratio: "9:16",
            resolution: "1080p",
            label: "9:16 竖屏 · 1080P",
            width: 1080,
            height: 1920,
            mp4: "earth.mp4",
            mp4Version: "v-old",
            stale: true,
          }),
        ],
        files: [
          { path: "page.html", name: "page.html", bytes: 200, mtime: 2000 },
          { path: "earth.mp4", name: "earth.mp4", bytes: 5000, mtime: 3000 },
          { path: "cover.jpg", name: "cover.jpg", bytes: 400, mtime: 4000 },
        ],
        revision: "r-stale",
      }),
      [card({ projectId: "earth", title: "地球有多重？", hasPage: true, hasVideo: true })],
    );
    renderViewer();

    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/page.html"));
    expect(document.getElementById("staleNote")?.textContent).toContain("页面已更新，成片尚未重新导出");
    expect(document.getElementById("staleNote")?.querySelector("a")?.getAttribute("href")).toContain("download=1");
    const seg = document.getElementById("previewSeg") as HTMLElement;
    expect(within(seg).getByRole("button", { name: "HTML 预览" })).toHaveClass("is-active");
    // 旧成片过期 → 当前规格不能直接下载，重新显示导出按钮
    expect(screen.getByRole("button", { name: "↓ 导出 MP4" })).toBeInTheDocument();

    // 切到上次成片：舞台按真实视频尺寸（1080×1920），Poster 用 cover.jpg
    await userEvent.setup().click(within(seg).getByRole("button", { name: "上次成片" }));
    await waitFor(() => expect(stage().querySelector("video")).not.toBeNull());
    expect(stage().style.aspectRatio).toBe("1080 / 1920");
    expect(stage().querySelector("video")?.getAttribute("poster")).toContain("/file/cover.jpg");

    // 重新导出完成：自动切回成片（新鲜版本）
    act(() => {
      backend.setState(
        baseState({
          ...backend.state(),
          videoVersion: "v-fresh",
          videoStale: false,
          exports: [
            exportOf({
              specKey: "9x16-1080p",
              ratio: "9:16",
              resolution: "1080p",
              label: "9:16 竖屏 · 1080P",
              width: 1080,
              height: 1920,
              mp4: "earth.mp4",
              mp4Version: "v-fresh",
              stale: false,
            }),
          ],
          revision: "r-fresh",
          updatedAt: 5000,
        }),
      );
    });
    await waitFor(() => {
      expect(stage().querySelector("video")?.getAttribute("src")).toContain("v=v-fresh");
    });
    expect(screen.queryByText("页面已更新，成片尚未重新导出。")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "↓ 下载 MP4" })).toBeInTheDocument();
  });

  test("草稿 → 正式作品自动切回；首次导出自动切到成片", async () => {
    const backend = mountBackend(baseState({ drafts: [draft("A", "深空称重台"), draft("B", "自然史档案")], revision: "r-draft" }), [
      card({ draftCount: 2 }),
    ]);
    renderViewer();

    // 只有草稿时默认预览推荐 / 第一个方向
    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/drafts/A.html"));
    expect(screen.getByText("方向草稿 · 深空称重台")).toBeInTheDocument();

    // 正式页面出现：自动从草稿切回正式作品
    act(() => {
      backend.setState(
        baseState({
          drafts: [draft("A", "深空称重台"), draft("B", "自然史档案")],
          page: "page.html",
          pageVersion: "p1",
          pageSize: { width: 1920, height: 1080 },
          files: [{ path: "page.html", name: "page.html", bytes: 200, mtime: 2000 }],
          revision: "r-page",
        }),
      );
    });
    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/page.html"));

    // 首次导出完成：自动切到成片
    act(() => {
      backend.setState(
        baseState({
          ...backend.state(),
          video: "earth.mp4",
          videoVersion: "v1",
          videoStale: false,
          videoSize: { width: 1920, height: 1080 },
          exports: [exportOf({ mp4: "earth.mp4", mp4Version: "v1" })],
          revision: "r-video",
        }),
      );
    });
    await waitFor(() => expect(stage()?.querySelector("video")?.getAttribute("src")).toContain("/file/earth.mp4"));
  });

  test("不再展示历史版本；文件抽屉列出项目全部文件", async () => {
    mountBackend(
      baseState({
        page: "page.html",
        pageVersion: "p2",
        pageSize: { width: 1920, height: 1080 },
        files: [
          { path: "page.html", name: "page.html", bytes: 200, mtime: 2000 },
          { path: "preview.jpg", name: "preview.jpg", bytes: 999, mtime: 2000 },
          { path: "preview-9x16.jpg", name: "preview-9x16.jpg", bytes: 999, mtime: 2000 },
          { path: "cover.jpg", name: "cover.jpg", bytes: 999, mtime: 2000 },
          { path: "brief.json", name: "brief.json", bytes: 60, mtime: 2000 },
          { path: "drafts.json", name: "drafts.json", bytes: 80, mtime: 2000 },
          { path: "research.json", name: "research.json", bytes: 70, mtime: 2000 },
          { path: "assets/bgm.wav", name: "bgm.wav", bytes: 2048, mtime: 1000 },
        ],
        revision: "r2",
      }),
      [card({ hasPage: true })],
    );
    renderViewer();
    await screen.findByRole("heading", { name: "地球有多重？" });

    // 主界面与文件抽屉都不再有历史版本入口
    expect(screen.queryByLabelText("历史版本")).not.toBeInTheDocument();
    expect(document.getElementById("versionSel")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: /^文件/ }));
    const drawer = document.getElementById("filesDrawer") as HTMLElement;
    expect(within(drawer).getByText("交付文件")).toBeInTheDocument();
    expect(within(drawer).queryByText("历史版本")).not.toBeInTheDocument();
    expect(drawer.querySelector('a[href*="/version/"]')).toBeNull();
    expect(within(drawer).getByText("便携交付")).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: "离线 HTML" }).getAttribute("href")).toBe(
      "/view/k/earth/download/html",
    );
    expect(within(drawer).getByRole("link", { name: "作品 ZIP" }).getAttribute("href")).toBe(
      "/view/k/earth/download/zip",
    );
    expect(within(drawer).getByRole("link", { name: "源码 ZIP" }).getAttribute("href")).toBe(
      "/view/k/earth/download/source",
    );

    // 文件抽屉能找齐「文件」按钮上的全部文件（含内部配置、封面与自检拼图）
    expect(within(drawer).getByText("8 个文件")).toBeInTheDocument();
    for (const shown of [
      "page.html",
      "preview.jpg",
      "preview-9x16.jpg",
      "cover.jpg",
      "brief.json",
      "drafts.json",
      "research.json",
      "assets/bgm.wav",
    ]) {
      expect(within(drawer).getByText(shown)).toBeInTheDocument();
    }
  });

  test("只有内部配置的项目：文件抽屉也列出文件，不显示为空", async () => {
    mountBackend(
      baseState({
        files: [{ path: "brief.json", name: "brief.json", bytes: 60, mtime: 2000 }],
        revision: "r-only-brief",
      }),
      [card()],
    );
    renderViewer();
    await screen.findByRole("heading", { name: "地球有多重？" });

    await userEvent.setup().click(screen.getByRole("button", { name: /^文件/ }));
    const drawer = document.getElementById("filesDrawer") as HTMLElement;
    expect(within(drawer).getByText("1 个文件")).toBeInTheDocument();
    expect(within(drawer).getByText("其他文件")).toBeInTheDocument();
    expect(within(drawer).getByText("brief.json")).toBeInTheDocument();
    expect(within(drawer).queryByText("项目里还没有文件")).not.toBeInTheDocument();
  });

  test("方案对比按需出现；资料与方案收纳在右侧文件抽屉，不再占常驻页签", async () => {
    mountBackend(
      baseState({
        drafts: [draft("A", "深空称重台"), draft("B", "自然史档案")],
        page: "page.html",
        pageVersion: "p1",
        pageSize: { width: 1920, height: 1080 },
        research: {
          lanes: [{ id: "lane-1", title: "地球质量", facts: [{ claim: "地球质量约 5.97×10²⁴ kg", source: "NASA" }] }],
          cautions: ["单位换算注意量级"],
        },
        files: [
          { path: "page.html", name: "page.html", bytes: 200, mtime: 2000 },
          { path: "drafts/A.html", name: "A.html", bytes: 120, mtime: 1000 },
          { path: "drafts/B.html", name: "B.html", bytes: 130, mtime: 1000 },
          { path: "assets/bgm.wav", name: "bgm.wav", bytes: 2048, mtime: 1000 },
        ],
        revision: "r3",
      }),
      [card({ hasPage: true, draftCount: 2 })],
    );
    renderViewer();

    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/page.html"));
    // 资料 / 选稿不是常驻页签，也没有固定流程
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByText("选稿")).not.toBeInTheDocument();

    // 多方案：工具栏出现「方案对比 2」，点开是对比网格
    const compareBtn = screen.getByRole("button", { name: /方案对比/ });
    expect(compareBtn).toHaveTextContent("2");
    await userEvent.setup().click(compareBtn);
    const compareCards = document.querySelectorAll(".v-draft");
    expect(compareCards.length).toBe(2);

    // 点方案 B → 画布预览该方向
    await userEvent.setup().click(document.querySelector('[data-draft="B"]') as HTMLElement);
    await waitFor(() => expect(stage().querySelector("iframe")?.getAttribute("src")).toContain("/file/drafts/B.html"));
    expect(screen.getByText("方向草稿 · 自然史档案")).toBeInTheDocument();

    // 文件抽屉：交付文件 / 设计方案 / 其他文件 / 参考资料（项目里的每个文件都能找到）
    await userEvent.setup().click(screen.getByRole("button", { name: /^文件/ }));
    const drawer = document.getElementById("filesDrawer") as HTMLElement;
    expect(drawer).toHaveClass("is-open");
    expect(within(drawer).getByText("4 个文件")).toBeInTheDocument();
    expect(within(drawer).getByText("交付文件")).toBeInTheDocument();
    expect(within(drawer).getByText("设计方案")).toBeInTheDocument();
    expect(within(drawer).getByText("其他文件")).toBeInTheDocument();
    expect(within(drawer).getByText("参考资料")).toBeInTheDocument();
    for (const shown of ["page.html", "drafts/A.html", "drafts/B.html", "assets/bgm.wav"]) {
      expect(within(drawer).getByText(shown)).toBeInTheDocument();
    }
    expect(within(drawer).getByText("地球质量约 5.97×10²⁴ kg")).toBeInTheDocument();
    expect(within(drawer).getByText("1 条事实")).toBeInTheDocument();

    // 从抽屉点方案 A 的「预览」→ 画布切到 A，抽屉收起
    const rowA = drawer.querySelector('[data-draft="A"]') as HTMLElement;
    await userEvent.setup().click(within(rowA).getByRole("button", { name: "预览" }));
    await waitFor(() => expect(stage().querySelector("iframe")?.getAttribute("src")).toContain("/file/drafts/A.html"));
    expect(drawer).not.toHaveClass("is-open");
  });

  test("规格下拉切换：比例 / 分辨率实时切换预览尺寸与导出按钮状态，导出后可直接下载", async () => {
    const backend = mountBackend(
      baseState({
        page: "page.html",
        pageVersion: "p1",
        pageSize: { width: 1920, height: 1080 },
        exports: [],
        files: [{ path: "page.html", name: "page.html", bytes: 200, mtime: 2000 }],
      }),
      [card({ hasPage: true })],
    );
    renderViewer();

    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/page.html"));
    // 下载 HTML 是次级操作；主操作是导出 MP4
    expect(screen.getByRole("link", { name: "下载 HTML" }).getAttribute("href")).toBe("/view/k/earth/download/html");
    expect(screen.getByRole("button", { name: "↓ 导出 MP4" })).toBeInTheDocument();
    expect((screen.getByLabelText("画面比例") as HTMLSelectElement).value).toBe("16:9");
    expect((screen.getByLabelText("分辨率") as HTMLSelectElement).value).toBe("1080p");
    expect(document.querySelector(".v-meta-size")?.textContent).toBe("1920×1080");
    expect(stage().style.aspectRatio).toBe("1920 / 1080");
    const initialFrame = stage().querySelector("iframe") as HTMLElement;
    expect(initialFrame.style.width).toBe("1920px");
    expect(initialFrame.style.height).toBe("1080px");

    // 切换比例：iframe 视口立即按 9:16 真实尺寸渲染，舞台比例同步变化
    await userEvent.setup().selectOptions(screen.getByLabelText("画面比例"), "9:16");
    await waitFor(() => expect(stage().style.aspectRatio).toBe("1080 / 1920"));
    expect(document.querySelector(".v-meta-size")?.textContent).toBe("1080×1920");
    const ratioFrame = stage().querySelector("iframe") as HTMLElement;
    expect(ratioFrame.style.width).toBe("1080px");
    expect(ratioFrame.style.height).toBe("1920px");

    // 切换分辨率：保持比例，提高像素尺寸
    await userEvent.setup().selectOptions(screen.getByLabelText("分辨率"), "4k");
    await waitFor(() => expect(document.querySelector(".v-meta-size")?.textContent).toBe("2160×3840"));
    const resFrame = stage().querySelector("iframe") as HTMLElement;
    expect(resFrame.style.width).toBe("1080px");
    expect(resFrame.style.height).toBe("1920px");
    expect(screen.getByRole("button", { name: "快速预览" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.setup().click(screen.getByRole("button", { name: "原尺寸" }));
    await waitFor(() => expect((stage().querySelector("iframe") as HTMLElement).style.width).toBe("2160px"));
    expect((stage().querySelector("iframe") as HTMLElement).style.height).toBe("3840px");
    expect(screen.getByRole("button", { name: "原尺寸" })).toHaveAttribute("aria-pressed", "true");

    // 切回快速预览后导出仍使用目标 4K 规格，不受预览降采样影响
    await userEvent.setup().click(screen.getByRole("button", { name: "快速预览" }));
    await waitFor(() => expect((stage().querySelector("iframe") as HTMLElement).style.width).toBe("1080px"));

    // 点击导出：直接发起 POST /export，不需要二次确认；按钮进入「导出中」
    await userEvent.setup().click(screen.getByRole("button", { name: "↓ 导出 MP4" }));
    expect(backend.exportRequests).toHaveLength(1);
    expect(backend.exportRequests[0]?.body).toEqual({ ratio: "9:16", resolution: "4k" });
    await waitFor(() => expect(screen.getByRole("button", { name: /导出中/ })).toBeDisabled());

    // 服务端轮询到进度：按钮显示百分比，顶部有进度条
    act(() => {
      backend.setState(
        baseState({
          ...backend.state(),
          busy: { kind: "export", progress: 46, text: "渲染 46 / 100 帧", ratio: "9:16", resolution: "4k", specKey: "9x16-4k" },
          revision: "r-busy",
        }),
      );
    });
    await waitFor(() => expect(screen.getByRole("button", { name: /导出中 46%/ })).toBeDisabled());
    expect(document.querySelector(".v-busy-line")?.getAttribute("aria-valuenow")).toBe("46");

    // 导出完成：该规格出现新鲜成片 → 预览切到成片，按钮变成下载 MP4
    act(() => {
      backend.setState(
        baseState({
          ...backend.state(),
          busy: null,
          video: "earth-9x16-4k.mp4",
          videoVersion: "v-4k",
          videoStale: false,
          videoSize: { width: 2160, height: 3840 },
          exports: [
            exportOf({
              specKey: "9x16-4k",
              ratio: "9:16",
              resolution: "4k",
              label: "9:16 竖屏 · 4K",
              width: 2160,
              height: 3840,
              mp4: "earth-9x16-4k.mp4",
              mp4Version: "v-4k",
            }),
          ],
          revision: "r-done",
        }),
      );
    });
    const download = await screen.findByRole("link", { name: "↓ 下载 MP4" });
    expect(download.getAttribute("href")).toContain("earth-9x16-4k.mp4");
    expect(download.getAttribute("href")).toContain("download=1");
    await waitFor(() => expect(stage().querySelector("video")?.getAttribute("src")).toContain("earth-9x16-4k.mp4"));

    // 切到还没导出过的规格：回到实时页面预览，按钮重新显示导出
    await userEvent.setup().selectOptions(screen.getByLabelText("分辨率"), "1080p");
    await waitFor(() => expect(stage()?.querySelector("iframe")?.getAttribute("src")).toContain("/file/page.html"));
    expect(screen.getByRole("button", { name: "↓ 导出 MP4" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "↓ 下载 MP4" })).not.toBeInTheDocument();
    expect(document.querySelector(".v-meta-size")?.textContent).toBe("1080×1920");
  });

  test("导出失败反馈：服务端 exportError 与 POST 失败都会显示提示，按钮恢复可重试", async () => {
    const backend = mountBackend(
      baseState({
        page: "page.html",
        pageVersion: "p1",
        pageSize: { width: 1920, height: 1080 },
        exportError: { specKey: "16x9-1080p", message: "渲染失败：Chrome 意外退出", at: 1000 },
      }),
      [card({ hasPage: true })],
    );
    renderViewer();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("导出失败：渲染失败：Chrome 意外退出");

    backend.setExportHandler(() => json({ error: "EXPORT_BUSY", message: "已有导出任务在进行中，请稍候。" }, 409));
    await userEvent.setup().click(screen.getByRole("button", { name: "↓ 导出 MP4" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("导出失败：已有导出任务在进行中"));
    expect(screen.getByRole("button", { name: "↓ 导出 MP4" })).toBeEnabled();
  });

  test("设置只保留 外观 / 作品存储 / 关于，外观可切换主题", async () => {
    mountBackend(baseState(), [card()]);
    renderViewer();
    await screen.findByRole("heading", { name: "地球有多重？" });

    await userEvent.setup().click(screen.getByRole("button", { name: /设置/ }));
    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(within(dialog).getByText("外观")).toBeInTheDocument();
    expect(within(dialog).getByText("作品存储")).toBeInTheDocument();
    expect(within(dialog).getByText("关于")).toBeInTheDocument();
    expect(within(dialog).getByText("~/flying-free")).toBeInTheDocument();
    expect(within(dialog).getByText("v0.1.1")).toBeInTheDocument();

    // 不再出现模型 / 密钥 / 子代理 / Shell / 推送 / 运行参数
    for (const removed of ["模型", "密钥", "子代理", "Shell 工具", "后台推送", "最大回合数", "内置工具"]) {
      expect(within(dialog).queryByText(removed)).not.toBeInTheDocument();
    }

    await userEvent.setup().click(dialog.querySelector('[data-theme-pick="dark"]') as HTMLElement);
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");

    // Escape 关闭
    await userEvent.setup().keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
  });

  test("对话框无障碍：焦点陷阱、Escape 仅关当前弹层并恢复焦点，背景 inert", async () => {
    mountBackend(
      baseState({
        page: "page.html",
        pageVersion: "p1",
        pageSize: { width: 1920, height: 1080 },
        files: [{ path: "page.html", name: "page.html", bytes: 200, mtime: 2000 }],
      }),
      [card({ hasPage: true })],
    );
    renderViewer();
    await screen.findByRole("heading", { name: "地球有多重？" });
    const user = userEvent.setup();

    const settingsButton = screen.getByRole("button", { name: /设置/ });
    await user.click(settingsButton);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    const settingsButtons = within(dialog).getAllByRole("button");
    const firstSettings = settingsButtons[0] as HTMLElement;
    const lastSettings = settingsButtons[settingsButtons.length - 1] as HTMLElement;
    await waitFor(() => expect(firstSettings).toHaveFocus());
    expect(document.querySelector(".topbar")).toHaveAttribute("inert");
    expect(document.querySelector(".v-rail")).toHaveAttribute("inert");
    expect(document.querySelector(".v-canvas")).toHaveAttribute("inert");

    lastSettings.focus();
    await user.tab();
    expect(firstSettings).toHaveFocus();
    await user.tab({ shift: true });
    expect(lastSettings).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument());
    await waitFor(() => expect(settingsButton).toHaveFocus());
    expect(document.querySelector(".topbar")).not.toHaveAttribute("inert");

    const filesButton = screen.getByRole("button", { name: /^文件/ });
    await user.click(filesButton);
    const drawer = screen.getByRole("dialog", { name: "项目文件" });
    expect(drawer).toHaveAttribute("aria-modal", "true");
    const drawerFocusables = Array.from(
      drawer.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"),
    );
    const firstDrawer = drawerFocusables[0] as HTMLElement;
    const lastDrawer = drawerFocusables[drawerFocusables.length - 1] as HTMLElement;
    await waitFor(() => expect(firstDrawer).toHaveFocus());
    expect(document.querySelector(".v-canvas")).toHaveAttribute("inert");

    lastDrawer.focus();
    await user.tab();
    expect(firstDrawer).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(drawer).not.toHaveClass("is-open"));
    await waitFor(() => expect(filesButton).toHaveFocus());
    expect(document.querySelector(".v-canvas")).not.toHaveAttribute("inert");
  });

  test("页面隐藏时暂停轮询，恢复可见后立即刷新", async () => {
    const backend = mountBackend(baseState({ revision: "r1" }), [card()]);
    renderViewer();
    await screen.findByRole("heading", { name: "地球有多重？" });

    const stateCalls = (): number =>
      (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([url]) =>
        url.endsWith("/state"),
      ).length;
    await waitFor(() => expect(stateCalls()).toBeGreaterThan(0));

    let hidden = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    try {
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      const pausedAt = stateCalls();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(stateCalls()).toBe(pausedAt);

      backend.setState(baseState({ revision: "r2", title: "恢复后的作品" }));
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(stateCalls()).toBeGreaterThan(pausedAt));
      await screen.findByRole("heading", { name: "恢复后的作品" });
    } finally {
      Reflect.deleteProperty(document, "hidden");
    }
  });

  test("根页面自动跳到最近项目；没有项目时显示引导", async () => {
    mountBackend(baseState({ title: "最新作品" }), [
      card({ projectId: "latest", title: "最新作品", updatedAt: Date.now() }),
      card({ projectId: "older", title: "旧作品", updatedAt: Date.now() - 86_400_000 }),
    ]);
    renderViewer(null);

    await screen.findByRole("heading", { name: "最新作品" });
    expect(window.location.pathname).toBe("/view/k/latest/");
  });

  test("没有任何项目：根页面显示「还没有作品项目」引导", async () => {
    mountBackend(baseState(), []);
    renderViewer(null);

    expect(await screen.findByText("还没有作品项目")).toBeInTheDocument();
    expect(screen.getByText(/在 Agent 对话中让 flying-free 创建一个项目/)).toBeInTheDocument();
    expect(screen.getByText("还没有作品项目", { selector: ".v-rail-empty" })).toBeInTheDocument();
  });

  test("同名项目在侧栏显示来源目录提示", async () => {
    mountBackend(baseState(), [
      card({ projectId: "moon-mass", title: "月球质量", sourceDir: "~/flying-free" }),
      card({
        projectId: "moon-mass-a7f3c21b",
        title: "月球质量",
        sourceDir: "~/WorkBuddy/2026-12-23-17-24-17",
      }),
    ]);
    renderViewer("moon-mass");

    const rail = await screen.findByLabelText("最近项目");
    expect(await within(rail).findByText("~/flying-free")).toBeInTheDocument();
    expect(within(rail).getByText("~/WorkBuddy/2026-12-23-17-24-17")).toBeInTheDocument();
    expect(within(rail).getAllByText("月球质量")).toHaveLength(2);
  });
});
