/**
 * 主题：14 套（tokens.css），"跟随系统"按系统深浅解析成具体主题。
 * 偏好存 localStorage，顶栏按钮只在最常用的浅色 / 深色之间切。
 */
import { useCallback, useEffect, useState } from "react";
import { demoThemes } from "../data/demo.ts";

const STORAGE_KEY = "studio:theme";
const DARK_THEMES = demoThemes.filter((theme) => theme.scheme === "dark").map((theme) => theme.id);

const resolveTheme = (id: string): string => {
  if (id !== "auto") return id;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

const readStored = (): string => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (demoThemes.some((theme) => theme.id === saved)) return saved as string;
  } catch {
    // 读不到就用默认
  }
  return "light";
};

const apply = (id: string): void => {
  const root = document.documentElement;
  const resolved = resolveTheme(id);
  root.setAttribute("data-theme", resolved);
  root.classList.toggle("dark", DARK_THEMES.includes(resolved));
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // 存储不可用
  }
};

export const useTheme = () => {
  const [theme, setThemeState] = useState<string>(() => readStored());

  useEffect(() => {
    apply(theme);
  }, [theme]);

  // "跟随系统"时监听系统切换
  useEffect(() => {
    if (theme !== "auto") return;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = (): void => apply("auto");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  const setTheme = useCallback((id: string) => {
    setThemeState(id);
    apply(id);
  }, []);

  /** 顶栏按钮：浅色 ⇄ 深色。 */
  const toggleLightDark = useCallback(() => {
    const isDark = document.documentElement.classList.contains("dark");
    setTheme(isDark ? "light" : "dark");
  }, [setTheme]);

  return { theme, setTheme, toggleLightDark };
};
