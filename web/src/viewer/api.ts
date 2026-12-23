/**
 * 作品空间里的同源地址。全部相对 `<base href="/view/<key>/">` 解析：
 * - 根页面 `/view/<key>/` 与项目页 `/view/<key>/<projectId>/` 用同一份前端包；
 * - 轮询同源 `projects.json` 与 `<projectId>/state`，文件走 `<projectId>/file/<path>`；
 * - 展示页发起导出走 `POST <projectId>/export`（同源 + key 门控）。
 */

const baseUrl = (): URL => new URL("./", document.baseURI);

/** 形如 `/view/<key>/` 的前缀。 */
export const basePath = (): string => baseUrl().pathname;

/** 当前地址对应的项目 id；根页面返回 null。 */
export const projectIdFromPath = (): string | null => {
  const path = window.location.pathname;
  const base = basePath();
  if (!path.startsWith(base)) return null;
  const rest = path.slice(base.length);
  const first = rest.split("/")[0] ?? "";
  if (!first) return null;
  try {
    return decodeURIComponent(first);
  } catch {
    return null;
  }
};

export const projectHref = (projectId: string): string => `${basePath()}${encodeURIComponent(projectId)}/`;

export const projectsUrl = (): string => `${basePath()}projects.json`;

export const stateUrl = (projectId: string): string => `${basePath()}${encodeURIComponent(projectId)}/state`;

export const fileUrl = (
  projectId: string,
  path: string,
  stamp?: string | number | null,
  download = false,
): string => {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const query: string[] = [];
  if (stamp !== undefined && stamp !== null && stamp !== "") query.push(`v=${encodeURIComponent(String(stamp))}`);
  if (download) query.push("download=1");
  return `${basePath()}${encodeURIComponent(projectId)}/file/${encodedPath}${query.length > 0 ? `?${query.join("&")}` : ""}`;
};

export const exportUrl = (projectId: string): string => `${basePath()}${encodeURIComponent(projectId)}/export`;

export type DownloadKind = "html" | "zip" | "source";

/** 只读自助交付入口：离线 HTML / 作品 ZIP / 源码 ZIP。 */
export const downloadUrl = (projectId: string, kind: DownloadKind): string =>
  `${basePath()}${encodeURIComponent(projectId)}/download/${kind}`;

export interface ExportRequestResult {
  accepted: boolean;
  specKey: string;
  ratio: string;
  resolution: string;
  width: number;
  height: number;
  output: string;
}

/** 展示页发起导出：POST /export（异步任务，进度与结果通过 state 轮询）。 */
export const requestExport = async (
  projectId: string,
  spec: { ratio: string; resolution: string },
): Promise<ExportRequestResult> => {
  const response = await fetch(exportUrl(projectId), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(spec),
  });
  const data = (await response.json().catch(() => ({}))) as Partial<ExportRequestResult> & {
    error?: string;
    message?: string;
  };
  if (!response.ok) {
    const error = new Error(data.message ?? `HTTP ${response.status}`) as Error & { code?: string };
    error.code = data.error ?? "EXPORT_FAILED";
    throw error;
  }
  return data as ExportRequestResult;
};

export const thumbnailUrl = (projectId: string, thumbnail: string, stamp: number): string =>
  `${basePath()}${encodeURIComponent(projectId)}/file/${thumbnail.split("/").map(encodeURIComponent).join("/")}?v=${Math.round(stamp)}`;

export const fetchJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, { cache: "no-cache", ...init });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
};
