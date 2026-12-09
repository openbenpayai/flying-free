/**
 * 文件面板（`FilesPane.tsx`）：分类筛选、目录子项、点文件在画布打开。
 *
 * 筛选规则（实现里的）：目录行只要「自己有匹配」或「子项有匹配」就留下；
 * 筛到具体类别时子项按类别过滤，筛「文件夹」或「全部」时子项全展开。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { FilesPane } from "./FilesPane.tsx";
import { useUiStore } from "../../store/uiStore.ts";

const row = (name: string): HTMLElement => document.querySelector(`[data-file="${name}"]`) as HTMLElement;
const filter = (key: string): HTMLElement => document.querySelector(`[data-filter="${key}"]`) as HTMLElement;
const names = (container: HTMLElement): (string | null)[] =>
  [...container.querySelectorAll(".file-row")].map((node) => node.getAttribute("data-file"));

describe("FilesPane", () => {
  test("默认「全部」：6 个顶层文件 + 2 个目录 + 4 个子项", () => {
    const { container } = render(<FilesPane />);
    expect(names(container)).toEqual([
      "index.html",
      "index.mp4",
      "brief.json",
      "drafts.json",
      "research.json",
      "workflow-state.json",
      "assets/",
      "hero-cup.png",
      "logo.svg",
      "scripts/",
      "render.mjs",
      "frames.json",
    ]);
    expect(row("hero-cup.png")).toHaveClass("is-indent");
    expect(row("assets/")).toHaveClass("is-dir");
    expect(row("index.html")).not.toHaveClass("is-indent");
  });

  test("筛选「图片」：保留有图片的目录行，子项只留图片", async () => {
    const user = userEvent.setup();
    const { container } = render(<FilesPane />);

    await user.click(filter("image"));
    expect(useUiStore.getState().fileFilter).toBe("image");
    expect(names(container)).toEqual(["assets/", "hero-cup.png", "logo.svg"]);
    expect(filter("image")).toHaveClass("is-active");
    expect(filter("all")).not.toHaveClass("is-active");
  });

  test("筛选「文件夹」：目录行 + 它们的全部子项", async () => {
    const user = userEvent.setup();
    const { container } = render(<FilesPane />);

    await user.click(filter("dir"));
    expect(names(container)).toEqual(["assets/", "hero-cup.png", "logo.svg", "scripts/", "render.mjs", "frames.json"]);
  });

  test("筛选「视频」/「页面」：只留对应那一项", async () => {
    const user = userEvent.setup();
    const { container } = render(<FilesPane />);

    await user.click(filter("video"));
    expect(names(container)).toEqual(["index.mp4"]);

    await user.click(filter("page"));
    expect(names(container)).toEqual(["index.html"]);
  });

  test("切回「全部」恢复完整列表", async () => {
    const user = userEvent.setup();
    const { container } = render(<FilesPane />);

    await user.click(filter("page"));
    await user.click(filter("all"));
    expect(container.querySelectorAll(".file-row")).toHaveLength(12);
  });

  test("没有任何匹配时显示空态", () => {
    act(() => {
      useUiStore.setState({ fileFilter: "script-none" });
    });
    render(<FilesPane />);
    expect(screen.getByText("这一类还没有文件")).toBeInTheDocument();
  });

  test("点 index.html：切到画布的页面模式", async () => {
    const user = userEvent.setup();
    useUiStore.setState({ tab: "files", canvasMode: "video" });
    render(<FilesPane />);

    await user.click(row("index.html"));
    expect(useUiStore.getState().tab).toBe("stage");
    expect(useUiStore.getState().canvasMode).toBe("page");
  });

  test("点 index.mp4：切到画布的成片模式", async () => {
    const user = userEvent.setup();
    useUiStore.setState({ tab: "files", canvasMode: "page" });
    render(<FilesPane />);

    await user.click(row("index.mp4"));
    expect(useUiStore.getState().tab).toBe("stage");
    expect(useUiStore.getState().canvasMode).toBe("video");
  });

  test("点其他文件：只是原型提示，不切页签", async () => {
    const user = userEvent.setup();
    useUiStore.setState({ tab: "files" });
    render(<FilesPane />);

    await user.click(row("brief.json"));
    expect(useUiStore.getState().tab).toBe("files");
    expect(useUiStore.getState().toast).toBe("原型演示：打开 brief.json");
  });

  test("下载按钮不冒泡到行（不触发打开）", async () => {
    const user = userEvent.setup();
    useUiStore.setState({ tab: "files" });
    render(<FilesPane />);

    await user.click(screen.getByRole("button", { name: "下载 index.html" }));
    expect(useUiStore.getState().tab).toBe("files");
    expect(useUiStore.getState().toast).toBe("原型演示：下载 index.html");
  });
});
