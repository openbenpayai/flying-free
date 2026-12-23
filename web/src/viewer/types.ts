/**
 * 作品展示服务（Viewer）前端的数据契约。
 * 与服务端 `src/viewer/state.ts` 的 `ViewerState` / `ViewerProjectCard` 对齐；
 * 这里不 import 服务端代码（避免把 node 模块带进浏览器包）。
 */

export interface ViewerBrief {
  title?: string;
  summary?: string;
  audience?: string;
  format?: string;
  canvas?: string;
  durationSec?: number;
  requirements?: string[];
  notes?: string;
}

export interface ViewerDraft {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
  recommendReason?: string;
  tags?: string[];
  highlights?: Record<string, string>;
  file: string;
  selected?: boolean;
}

export interface ViewerFile {
  path: string;
  name: string;
  bytes: number;
  mtime: number;
}

export interface ViewerSize {
  width: number;
  height: number;
}

export interface ViewerBusy {
  kind: string;
  progress: number;
  text?: string;
  ratio?: string;
  resolution?: string;
  specKey?: string;
}

export interface ViewerExport {
  specKey: string;
  ratio: string | null;
  resolution: string | null;
  label: string;
  width: number;
  height: number;
  mp4: string;
  mp4Version: string;
  stale: boolean;
  bytes: number;
  durationMs: number;
  exportedAt: number;
}

export interface ViewerExportError {
  specKey?: string;
  code?: string;
  message: string;
  at: number;
}

export interface ViewerState {
  projectId: string;
  title: string;
  brief: ViewerBrief | null;
  drafts: ViewerDraft[];
  selectedDraft: string | null;
  research: Research | null;
  page: string | null;
  pageVersion: string | null;
  video: string | null;
  videoVersion: string | null;
  /** 页面在导出后又改过：成片落后于当前 page.html */
  videoStale: boolean;
  cover: string | null;
  /** 展示画幅标签（按实际宽高得出，如 9:16） */
  canvas: string;
  /** 项目声明画幅（缺省 16:9） */
  declaredCanvas?: string;
  /** 页面实际尺寸；没有 page.html 为 null */
  pageSize?: ViewerSize | null;
  /** 当前作品完整依赖指纹（源码 + 素材） */
  fingerprint?: string;
  /** 成片实际尺寸；没有成片为 null */
  videoSize?: ViewerSize | null;
  /** 按规格独立保存的已导出成片 */
  exports?: ViewerExport[];
  /** 展示页发起导出失败的原因；没有为 null */
  exportError?: ViewerExportError | null;
  width: number;
  height: number;
  durationSec: number | null;
  files: ViewerFile[];
  busy: ViewerBusy | null;
  revision: string;
  updatedAt: number;
}

export interface ViewerProjectCard {
  projectId: string;
  title: string;
  updatedAt: number;
  hasPage: boolean;
  hasVideo: boolean;
  draftCount: number;
  format: string | null;
  durationSec: number | null;
  canvas: string | null;
  thumbnail: string | null;
  busy: ViewerBusy | null;
  /** 同名作品并存时的来源目录提示 */
  sourceDir?: string;
}

export interface ViewerAppInfo {
  version: string;
  /** 当前生效的作品目录（绝对路径，点工作目录按钮时复制） */
  workCwd: string;
  /** 展示用短路径（主目录替换成 `~`） */
  workDirLabel: string;
}

export interface ProjectsPayload {
  projects: ViewerProjectCard[];
  app?: ViewerAppInfo;
}

export interface ResearchFact {
  claim: string;
  source?: string;
  detail?: string;
}

export interface ResearchLane {
  id?: string;
  title?: string;
  status?: string;
  summary?: string;
  facts?: ResearchFact[];
}

export interface Research {
  lanes?: ResearchLane[];
  cautions?: string[];
}
