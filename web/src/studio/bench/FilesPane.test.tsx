/**
 * 文件面板（`FilesPane.tsx`）：真实文件树、分类筛选、目录子项、下载链接、点页面 / 视频在画布打开。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { FilesPane, formatBytes, kindOf } from "./FilesPane.tsx";
import { projectFile, projectSnapshot } from "../../test/helpers.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const row = (path: string): HTMLElement => document.querySelector(`[data-file="${path}"]`) as HTMLElement;
const filter = (key: string): HTMLElement => document.querySelector(`[data-filter="${key}"]`) as HTMLElement;
const names = (container: HTMLElement): (string | null)[] =>
  [...container.querySelectorAll(".file-row")].map((node) => node.getAttribute("data-file"));

const setFiles = (files: ReturnType<typeof projectFile>[], patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({ project: projectSnapshot({ files, ...patch }) as never, loading: false });
  });
};

const DEMO_FILES = [
  projectFile("index.html", "file", 14_000),
  projectFile("index.mp4", "file", 8_400_000),
  projectFile("brief.json", "file", 1_100),
  projectFile("assets", "dir"),
  projectFile("assets/hero-cup.png", "file", 1_800_000),
  projectFile("assets/logo.svg", "file", 12_000),
  projectFile("scripts", "dir"),
  projectFile("scripts/render.mjs", "file", 4_100),
];

describe("kindOf / formatBytes", () => {
  test("按后缀分类", () => {
    expect(kindOf(projectFile("index.html"))).toBe("page");
    expect(kindOf(projectFile("index.mp4"))).toBe("video");
    expect(kindOf(projectFile("a.png"))).toBe("image");
    expect(kindOf(projectFile("a.svg"))).toBe("image");
    expect(kindOf(projectFile("render.mjs"))).toBe("script");
    expect(kindOf(projectFile("notes.txt"))).toBe("other");
    expect(kindOf(projectFile("assets", "dir"))).toBe("dir");
  });

  test("字节数格式化", () => {
    expect(formatBytes(undefined)).toBe("");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(14_000)).toBe("13.7 KB");
    expect(formatBytes(8_400_000)).toBe("8.0 MB");
  });
});

describe("FilesPane", () => {
  test("项目目录为空：显示空态", () => {
    setFiles([]);
    render(<FilesPane />);
    expect(screen.getByText("项目目录还是空的")).toBeInTheDocument();
  });

  test("渲染真实文件树：顶层 + 目录子项，目录标 is-dir，子项缩进", () => {
    setFiles(DEMO_FILES);
    const { container } = render(<FilesPane />);

    expect(names(container)).toEqual([
      "index.html",
      "index.mp4",
      "brief.json",
      "assets",
      "assets/hero-cup.png",
      "assets/logo.svg",
      "scripts",
      "scripts/render.mjs",
    ]);
    expect(row("assets")).toHaveClass("is-dir");
    expect(row("assets/hero-cup.png")).toHaveClass("is-indent");
    expect(row("index.html")).not.toHaveClass("is-indent");
    expect(row("index.mp4").querySelector(".size")).toHaveTextContent("8.0 MB");
  });

  test("筛选计数来自真实文件", () => {
    setFiles(DEMO_FILES);
    render(<FilesPane />);
    expect(filter("all").querySelector("span")).toHaveTextContent("8");
    expect(filter("page").querySelector("span")).toHaveTextContent("1");
    expect(filter("video").querySelector("span")).toHaveTextContent("1");
    expect(filter("image").querySelector("span")).toHaveTextContent("2");
    expect(filter("dir").querySelector("span")).toHaveTextContent("2");
  });

  test("筛选「图片」：保留有图片的目录行，子项只留图片", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    const { container } = render(<FilesPane />);

    await user.click(filter("image"));
    expect(useUiStore.getState().fileFilter).toBe("image");
    expect(names(container)).toEqual(["assets", "assets/hero-cup.png", "assets/logo.svg"]);
    expect(filter("image")).toHaveClass("is-active");
    expect(filter("all")).not.toHaveClass("is-active");
  });

  test("筛选「文件夹」：目录行 + 它们的全部子项", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    const { container } = render(<FilesPane />);

    await user.click(filter("dir"));
    expect(names(container)).toEqual([
      "assets",
      "assets/hero-cup.png",
      "assets/logo.svg",
      "scripts",
      "scripts/render.mjs",
    ]);
  });

  test("筛选「视频」/「页面」：只留对应那一项", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    const { container } = render(<FilesPane />);

    await user.click(filter("video"));
    expect(names(container)).toEqual(["index.mp4"]);

    await user.click(filter("page"));
    expect(names(container)).toEqual(["index.html"]);
  });

  test("没有任何匹配时显示空态", async () => {
    const user = userEvent.setup();
    setFiles([projectFile("index.html")]);
    render(<FilesPane />);
    await user.click(filter("video"));
    expect(screen.getByText("这一类还没有文件")).toBeInTheDocument();
  });

  test("点 index.html：切到画布的页面模式", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    useUiStore.setState({ tab: "files", canvasMode: "video" });
    render(<FilesPane />);

    await user.click(row("index.html"));
    expect(useUiStore.getState().tab).toBe("stage");
    expect(useUiStore.getState().canvasMode).toBe("page");
    expect(useUiStore.getState().canvas).toEqual({ kind: "page", path: "index.html" });
  });

  test("点 index.mp4：切到画布的成片模式", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    useUiStore.setState({ tab: "files", canvasMode: "page" });
    render(<FilesPane />);

    await user.click(row("index.mp4"));
    expect(useUiStore.getState().canvasMode).toBe("video");
    expect(useUiStore.getState().canvas).toEqual({ kind: "video", path: "index.mp4" });
  });

  test("点其他文件不切页签", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    useUiStore.setState({ tab: "files" });
    render(<FilesPane />);

    await user.click(row("brief.json"));
    expect(useUiStore.getState().tab).toBe("files");
  });

  test("下载链接指向项目文件接口，且不冒泡到行", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    useUiStore.setState({ tab: "files" });
    render(<FilesPane />);

    const download = screen.getByRole("link", { name: "下载 index.html" });
    expect(download).toHaveAttribute("href", "/api/projects/p1/raw/index.html?download=1");

    await user.click(download);
    expect(useUiStore.getState().tab).toBe("files");
  });

  test("目录没有下载链接", () => {
    setFiles(DEMO_FILES);
    render(<FilesPane />);
    expect(screen.queryByRole("link", { name: "下载 assets" })).toBeNull();
  });

  test("文件太多被截断时给出提示", () => {
    setFiles([projectFile("index.html")], { truncated: true });
    render(<FilesPane />);
    expect(screen.getByText(/只列出前 2000 项/)).toBeInTheDocument();
  });

  test("刷新按钮重拉项目快照", async () => {
    const user = userEvent.setup();
    setFiles(DEMO_FILES);
    const calls: string[] = [];
    const original = useStudioStore.getState().refreshProject;
    act(() => {
      useStudioStore.setState({
        refreshProject: async () => {
          calls.push("refresh");
        },
      });
    });
    render(<FilesPane />);

    await user.click(document.getElementById("filesRefresh") as HTMLElement);
    expect(calls).toEqual(["refresh"]);
    act(() => {
      useStudioStore.setState({ refreshProject: original });
    });
  });
});
