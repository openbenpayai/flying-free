/**
 * 项目目录里的产物文件名约定（权威定义；前端在 `web/src/store/files.ts` 镜像一份）。
 *
 * - `page.html`：agent 写的单文件互动页面（画布预览与导出的入口）
 * - `video.mp4`：导出成片
 *
 * 旧项目用过 `index.html` / `index.mp4`：读取项目时由 `server/project.ts` 的
 * `migrateLegacyArtifacts` 顺手改成新名字（目标文件已存在则不动）。
 */
export const PAGE_FILE = "page.html";
export const VIDEO_FILE = "video.mp4";
export const LEGACY_PAGE_FILE = "index.html";
export const LEGACY_VIDEO_FILE = "index.mp4";
