/**
 * 前端测试的公共环境（jsdom 缺的浏览器 API + 每个用例前后的清理）。
 *
 * 这里只放"环境"，不放断言辅助——辅助在 `helpers.ts`。
 */
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

/* ───────── jsdom 缺的浏览器 API ───────── */

/** 预览画布用 ResizeObserver；jsdom 没有，给个空实现。 */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (!("ResizeObserver" in globalThis)) {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverStub;
}

/** useTheme 的"跟随系统"要 matchMedia；jsdom 没有。 */
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

/** 默认可用：任何测试都能再覆盖（`vi.stubGlobal("fetch", …)`）。 */
globalThis.fetch = async () => new Response("{}", { status: 200 });

/* ───────── 每个用例前后 ───────── */

afterEach(() => {
  cleanup();
  vi.useFakeTimers();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.classList.remove("dark");
});
