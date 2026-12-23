/**
 * 作品空间里的展示小工具：时间 / 大小 / 画幅标签 / 文件版本戳。
 */
import type { ViewerFile, ViewerProjectCard } from "./types.ts";

export const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));

export const fmtBytes = (bytes: number | undefined): string => {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
};

export const fmtTime = (ms: number | null | undefined): string => {
  if (!ms) return "—";
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

export const relativeTime = (timestamp: number, now = Date.now()): string => {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)} 天前`;
  return fmtTime(timestamp).slice(0, 10);
};

/** 侧栏项目副标题：`20s · 视频` / `交互页面`。 */
export const projectSubtitle = (card: ViewerProjectCard): string => {
  const parts: string[] = [];
  if (card.durationSec) parts.push(`${card.durationSec}s`);
  if (card.format) parts.push(card.format);
  else if (card.hasVideo) parts.push("视频");
  else if (card.hasPage) parts.push("交互页面");
  else if (card.draftCount > 0) parts.push("草稿");
  return parts.join(" · ");
};

/** 项目内文件的内容版本戳（时间 + 大小），拼到预览地址上让浏览器重新加载。 */
export const stampOfPath = (files: readonly ViewerFile[], path: string): string => {
  const file = files.find((item) => item.path === path);
  return file ? `${Math.round(file.mtime)}-${file.bytes}` : "";
};
