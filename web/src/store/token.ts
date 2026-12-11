/**
 * 访问令牌：本机服务的 `/api/*` 需要它（见 `src/server/guard.ts`）。
 *
 * 令牌**不能**从 HTTP 上拿——任何能打 loopback 的进程都能读页面源码，那等于没设。
 * 来源按优先级：
 * 1. Electron 主进程经 preload 注入（`window.flyingFreeDesktop.token`）；
 * 2. 地址栏 `?token=`（服务端启动时打印的地址）：读到后存进 localStorage，并从地址栏抹掉；
 * 3. localStorage 里上次存的。
 *
 * 用法：fetch 走 `authHeaders()`；不能设请求头的场合（EventSource / iframe / `<video>` / 下载）走 `withToken(url)`。
 */
const STORAGE_KEY = "flying-free:token";
const HEADER = "x-flying-free-token";

interface DesktopBridge {
  token?: unknown;
}

let cached: string | undefined;

const desktopToken = (): string => {
  const bridge = (window as Window & { flyingFreeDesktop?: DesktopBridge }).flyingFreeDesktop;
  return typeof bridge?.token === "string" ? bridge.token : "";
};

const storedToken = (): string => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    // 隐私模式等场景下 localStorage 不可用：退化成"没有令牌"
    return "";
  }
};

/** 当前令牌（没有就是空串）。桌面端注入的令牌永远优先；浏览器里读一次 localStorage 后缓存。 */
export const getToken = (): string => {
  const injected = desktopToken();
  if (injected) return injected;
  if (cached === undefined) cached = storedToken();
  return cached;
};

/** 写入 / 清除令牌（TokenGate 里用户粘贴时用；空串 = 清除）。 */
export const setToken = (token: string): void => {
  const value = token.trim();
  cached = value;
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, value);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 存不了就只在本次会话里有效
  }
};

/** 启动时调一次：地址栏带 `?token=` 就记住并抹掉（免得令牌留在历史记录 / 截图里）。 */
export const rememberTokenFromUrl = (): void => {
  const url = new URL(window.location.href);
  const value = url.searchParams.get("token");
  if (value === null) return;
  if (value !== "") setToken(value);
  url.searchParams.delete("token");
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
};

/** fetch 的鉴权头；没有令牌时不加（服务端没要求时保持请求原样）。 */
export const authHeaders = (): Record<string, string> => {
  const token = getToken();
  return token ? { [HEADER]: token } : {};
};

/** 给不能设请求头的 URL 追加 `?token=`（已有查询串就用 `&`）。 */
export const withToken = (path: string): string => {
  const token = getToken();
  if (!token) return path;
  return `${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
};
