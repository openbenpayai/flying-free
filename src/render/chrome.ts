/**
 * 无头 Chrome + CDP（render-design-v0 §7.1）。只用 Node 自带的 WebSocket，不引新依赖。
 *
 * 三层结构：
 * - `Browser`：一个 Chrome 进程 + **浏览器级** CDP 连接（`/json/version` 的 WebSocket）。
 * - `BrowserContext`：`Target.createBrowserContext` 建的隔离上下文；不同作品页面之间
 *   不共享 Cookie / localStorage / 缓存。
 * - `ChromePage`：上下文里的一个页面（`Target.createTarget` + `Target.attachToTarget`）。
 *
 * 复用的只有浏览器进程：连续自检 / 导出不必每次重启 Chrome，但每次任务仍是干净上下文。
 *
 * 逐帧出图靠两件事：
 * - **CDP 虚拟时间**（`Emulation.setVirtualTimePolicy`）：定时器、`requestAnimationFrame`、
 *   `Date.now` / `performance.now` 跟着它走，每帧只推进 1000/fps 毫秒。
 * - **显式时间轴定位**（`seek`）：CSS 动画 / transition 跑在 Chrome 的**合成线程**上，不跟虚拟时间走，
 *   只冻结虚拟时间的话它们仍按真实时间前进，截出来的画面比时间轴超前（同一段动画重复导出结果还不一样）。
 *   所以打开页面时先把动画全部暂停，之后每一帧用 Web Animations API 把播放头设到 `frame / fps`。
 *   页面实现了 `window.__ff.seek(t)` / `window.__ff.renderAt(t)` 时交给页面自己定位（自定义时间轴优先）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LAUNCH_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = Number(process.env.FF_CDP_TIMEOUT_MS ?? 30_000);
/** 建 / 销毁上下文是轻量操作；卡住就该放弃这个浏览器实例，别拖住整次任务。 */
const CONTEXT_TIMEOUT_MS = 15_000;
/** 页面报错只留前 N 条：自检要的是"有没有、第一条是什么"，不是完整日志。 */
const MAX_PAGE_ERRORS = 20;
/** 单帧截图等合成器的时间：正常几毫秒；超了就换一条取图路径，别让整次导出卡死在这里。 */
const shotTimeoutMs = (): number => {
  const value = Number(process.env.FF_SHOT_TIMEOUT_MS ?? 3_000);
  return Number.isFinite(value) && value > 0 ? value : 3_000;
};
/** 截图取不到新帧时推进的虚拟时间：极小一点，只为了逼一次 BeginFrame（对 JS 时钟的影响可忽略）。 */
const SHOT_NUDGE_MS = 0.5;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GPU 策略（P2 对照用）：默认沿用历史行为（`--disable-gpu`，画面更稳）。
 * `FF_CHROME_GPU=1` 放开 GPU 加速做对照测试；`0` 显式关闭。
 */
const gpuEnabled = (value?: boolean): boolean => value ?? process.env.FF_CHROME_GPU === "1";

const launchArgs = (profile: string, options: BrowserLaunchOptions): string[] => [
  "--headless=new",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  ...(gpuEnabled(options.gpu) ? [] : ["--disable-gpu"]),
  "--hide-scrollbars",
  "--mute-audio",
  "--force-device-scale-factor=1",
  "--disable-background-networking",
  "--disable-extensions",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  ...(options.noSandbox ? ["--no-sandbox"] : []),
  "about:blank",
];

export interface PageInfo {
  /** 页面实现了 `window.__ff.meta` 时给出（render-design §3） */
  ffMeta?: {
    width?: number;
    height?: number;
    fps?: number;
    durationMs?: number;
    audio?: {
      voice?: Array<{
        id?: string;
        sceneId?: string;
        path: string;
        startMs: number;
        durationMs?: number;
        gainDb?: number;
        fadeInMs?: number;
        fadeOutMs?: number;
      }>;
      music?: {
        path: string;
        gainDb?: number;
        duckDb?: number;
        fadeInMs?: number;
        fadeOutMs?: number;
      };
      sounds?: Array<{
        id?: string;
        sceneId?: string;
        path: string;
        startMs: number;
        durationMs?: number;
        gainDb?: number;
        fadeInMs?: number;
        fadeOutMs?: number;
      }>;
    };
  };
  /** 页面协议声明的场景时间线（用于 scenes / transitions 采样与质量审计） */
  scenes?: Array<{
    id: string;
    name?: string;
    startMs: number;
    endMs: number;
    previewAtMs?: number;
  }>;
  /** 页面当前实际包含的字幕时间线 */
  captions?: Array<{
    id: string;
    text: string;
    startMs: number;
    endMs: number;
    sceneId?: string;
  }>;
  /** `<html data-duration-ms>` / `<body data-duration-ms>` 显式指定的时长 */
  explicitDurationMs?: number;
  /** 页面里所有有限时长的 CSS 动画 / transition 的最晚结束时间 */
  animationEndMs: number;
}

export interface ChromeOptions {
  chromePath: string;
  width: number;
  height: number;
  signal?: AbortSignal;
  /** 渲染进程起不来时（容器 / 受限环境）置 true：加 `--no-sandbox`。默认不开。 */
  noSandbox?: boolean;
  /** 关掉浏览器进程复用，强制一次性实例（回退 / 对照用）。 */
  disableReuse?: boolean;
}

export interface BrowserLaunchOptions {
  chromePath: string;
  noSandbox?: boolean;
  /** 显式指定 GPU 策略，省略时读 `FF_CHROME_GPU` */
  gpu?: boolean;
}

interface Waiter {
  method: string;
  /** 有值时只认这个调试会话发出的事件（浏览器级连接下多个页面共用一条 socket） */
  sessionId?: string;
  resolve: (params: unknown) => void;
  reject?: (error: Error) => void;
}

class Connection {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly waiters: Waiter[] = [];
  private readonly listeners: Array<(method: string, params: any, sessionId?: string) => void> = [];
  private readonly closeListeners: Array<() => void> = [];
  private closed: Error | undefined;

  private readonly socket: WebSocket;

  /**
   * 订阅所有事件（不需要应答的）。`sessionId` 是事件来源的页面会话（浏览器级事件没有）。
   * 返回退订函数：页面关闭时必须退订，否则连续自检会在同一条连接上堆一批失效监听器。
   */
  onEvent(listener: (method: string, params: any, sessionId?: string) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  /** 连接断开（Chrome 崩溃 / 被杀 / 正常关闭）时通知：管理器据此丢弃失效浏览器实例。 */
  onClose(listener: () => void): () => void {
    if (this.closed) {
      listener();
      return () => undefined;
    }
    this.closeListeners.push(listener);
    return () => {
      const index = this.closeListeners.indexOf(listener);
      if (index >= 0) this.closeListeners.splice(index, 1);
    };
  }

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.onmessage = (event) => this.onMessage(String(event.data));
    socket.onclose = () => this.fail(new Error("Chrome 调试连接已断开"));
    socket.onerror = () => this.fail(new Error("Chrome 调试连接出错"));
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
    for (const waiter of this.waiters.splice(0)) waiter.reject?.(error);
    for (const listener of this.closeListeners.splice(0)) {
      try {
        listener();
      } catch {
        // 清理回调出错不影响协议
      }
    }
  }

  private onMessage(raw: string): void {
    let message: { id?: number; method?: string; result?: unknown; error?: { message: string }; params?: unknown; sessionId?: string };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
      return;
    }
    if (message.method) {
      for (const listener of this.listeners) {
        try {
          listener(message.method, message.params, message.sessionId);
        } catch {
          // 监听器出错不影响协议
        }
      }
      for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
        const waiter = this.waiters[i] as Waiter;
        if (waiter.method !== message.method) continue;
        // 只认自己的会话：两个页面同时等 virtualTimeBudgetExpired 时不能互相唤醒
        if (waiter.sessionId !== message.sessionId) continue;
        this.waiters.splice(i, 1);
        waiter.resolve(message.params);
      }
    }
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = CALL_TIMEOUT_MS, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome 无响应（${method} 超过 ${timeoutMs / 1000}s）`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  once(method: string, timeoutMs = CALL_TIMEOUT_MS, sessionId?: string): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { method, resolve };
      if (sessionId !== undefined) waiter.sessionId = sessionId;
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`等待 ${method} 超过 ${timeoutMs / 1000}s`));
      }, timeoutMs);
      waiter.resolve = (params) => {
        clearTimeout(timer);
        resolve(params);
      };
      waiter.reject = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      this.waiters.push(waiter);
    });
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // 已断开
    }
  }
}

const INFO_SCRIPT = `(() => {
  const ff = window.__ff && window.__ff.meta ? window.__ff.meta : undefined;
  const scenes = window.__ff && Array.isArray(window.__ff.scenes) ? window.__ff.scenes : undefined;
  const captions = window.__ff && Array.isArray(window.__ff.captions) ? window.__ff.captions : undefined;
  const attr = Number((document.documentElement && document.documentElement.dataset.durationMs) || (document.body && document.body.dataset.durationMs) || 0);
  let end = 0;
  for (const animation of document.getAnimations()) {
    const timing = animation.effect && animation.effect.getComputedTiming();
    if (timing && Number.isFinite(timing.endTime) && timing.endTime > end) end = timing.endTime;
  }
  return {
    ffMeta: ff,
    ...(scenes ? { scenes } : {}),
    ...(captions ? { captions } : {}),
    explicitDurationMs: attr > 0 ? attr : undefined,
    animationEndMs: end
  };
})()`;

/**
 * 冻结动画：全部暂停、播放头拨回 0，并记下基准位置。
 * 之后每帧由 `seekScript` 显式定位——这是"同一动画多次导出关键帧一致"的前提。
 */
const FREEZE_ANIMATIONS = `(() => {
  let count = 0;
  for (const animation of document.getAnimations()) {
    try {
      animation.pause();
      animation.currentTime = 0;
      animation.__ffBase = 0;
      animation.__ffSeenAt = 0;
      count += 1;
    } catch (error) {}
  }
  // 保活：动画全暂停之后合成器彻底静下来，Page.captureScreenshot 会一直等不到新帧。
  // 放一个视口外、不可见的无限动画让合成器持续出帧——不影响画面，也不参与 seek。
  // 挂在 <html> 上而不是 <body>：作品页面常用 body 的子元素选择器（如 :last-child），
  // 往 body 里塞一个节点会改变它们的匹配结果。
  try {
    const keep = document.createElement("div");
    keep.setAttribute("data-ff-keepalive", "1");
    keep.style.cssText = "position:fixed;left:-4px;top:-4px;width:1px;height:1px;background:#000;pointer-events:none";
    document.documentElement.appendChild(keep);
    keep.animate([{ transform: "translateX(0px)" }, { transform: "translateX(1px)" }], {
      duration: 1e9,
      iterations: Infinity,
    });
  } catch (error) {}
  return count;
})()`;

/**
 * 把时间轴定位到 `ms`：页面自己实现了 `window.__ff.seek` / `renderAt` 就交给它，
 * 否则用 Web Animations API 把每个动画的播放头设到该时间（页面后来新建的动画以它当时的位置为基准）。
 */
const seekScript = (ms: number): string => `(() => {
  const ff = window.__ff;
  const custom = ff && (ff.seek || ff.renderAt);
  if (typeof custom === "function") {
    try {
      custom(${ms});
      return "custom";
    } catch (error) {}
  }
  let count = 0;
  for (const animation of document.getAnimations()) {
    try {
      const target = animation.effect && animation.effect.target;
      if (target && target.getAttribute && target.getAttribute("data-ff-keepalive")) continue;
      if (typeof animation.__ffBase !== "number") {
        animation.pause();
        animation.__ffBase = typeof animation.currentTime === "number" ? animation.currentTime : 0;
        animation.__ffSeenAt = ${ms};
      }
      animation.pause();
      animation.currentTime = animation.__ffBase + (${ms} - animation.__ffSeenAt);
      count += 1;
    } catch (error) {}
  }
  // 逼一次样式与布局，让上面的定位真正落到这一帧上
  void document.documentElement.offsetHeight;
  return count;
})()`;

const READY_SCRIPT = `Promise.all([
  document.fonts ? document.fonts.ready : Promise.resolve(),
  ...Array.from(document.images).map((image) => (image.decode ? image.decode().catch(() => undefined) : undefined)),
]).then(() => true)`;

const openSocket = (socket: WebSocket): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("连 Chrome 调试端点超时")), 15_000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("连不上 Chrome 调试端点"));
    };
  });

/** 截图的耗时拆解（P2）：CDP 等待与 Base64 解码分开记，方便定位长尾。 */
export interface ShotStats {
  retries: number;
  cdpMs: number;
  decodeMs: number;
}

/** 页面渲染耗时拆解（P0 诊断）：浏览器生命周期三段 + 截图明细。 */
export interface PageTimingBreakdown {
  model: "one-shot" | "shared";
  launchMs: number;
  contextMs: number;
  prepareMs: number;
  shots: ShotStats;
}

/**
 * 一个 Chrome 进程（浏览器级 CDP 连接）。
 * 页面不直接持有它：一次任务一个 `BrowserContext`，任务结束只销毁上下文，进程留给下一个任务。
 */
export class Browser {
  readonly connection: Connection;
  /** 进程启动到可连接（复用命中时为 0，启动成本已经摊在第一次获取上） */
  readonly launchMs: number;
  private launchMsReported = false;
  private readonly child: ChildProcess;
  private readonly profile: string;
  private readonly stderr: string[];
  private closed = false;

  private constructor(child: ChildProcess, profile: string, connection: Connection, stderr: string[], launchMs: number) {
    this.child = child;
    this.profile = profile;
    this.connection = connection;
    this.stderr = stderr;
    this.launchMs = launchMs;
    // Chrome 崩溃 / 被杀 / 连接意外断开：把实例标记为已关闭并清理子进程与临时目录，
    // 下一次获取时 BrowserManager 看到 isClosed 就会重建，不会复用死进程。
    connection.onClose(() => {
      if (this.closed) return;
      this.closed = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // 已退出
      }
      rmSync(profile, { recursive: true, force: true });
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * 浏览器启动成本只记到第一个页面的诊断里：后续页面复用同一进程，
   * launchMs 必须是 0，否则诊断 / 基准会把一次启动重复累加。
   */
  consumeLaunchMs(): number {
    if (this.launchMsReported) return 0;
    this.launchMsReported = true;
    return this.launchMs;
  }

  static async launch(options: BrowserLaunchOptions): Promise<Browser> {
    const startedAt = Date.now();
    const profile = mkdtempSync(join(tmpdir(), "ff-chrome-"));
    const stderr: string[] = [];
    const child = spawn(options.chromePath, launchArgs(profile, options), { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString());
      if (stderr.length > 40) stderr.shift();
    });

    const cleanup = (): void => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 已退出
      }
      rmSync(profile, { recursive: true, force: true });
    };

    try {
      const portFile = join(profile, "DevToolsActivePort");
      const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
      while (!existsSync(portFile)) {
        if (child.exitCode !== null) {
          throw new Error(`Chrome 启动失败（退出码 ${child.exitCode}）：${stderr.join("").slice(-400)}`);
        }
        if (Date.now() > deadline) throw new Error("Chrome 启动超时");
        await delay(100);
      }
      const port = readFileSync(portFile, "utf8").split("\n")[0]?.trim();
      const version = (await (
        await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(10_000) })
      ).json()) as { webSocketDebuggerUrl?: string };
      if (!version.webSocketDebuggerUrl) throw new Error("Chrome 没有给出调试端点");

      const socket = new WebSocket(version.webSocketDebuggerUrl);
      await openSocket(socket);
      return new Browser(child, profile, new Connection(socket), stderr, Date.now() - startedAt);
    } catch (error) {
      cleanup();
      const detail = error instanceof Error ? error.message : String(error);
      const sandbox = /sandbox/i.test(stderr.join(""));
      throw new Error(
        `${detail}${sandbox ? "。Chrome 渲染进程的沙箱初始化失败：受限环境里可以设 FF_CHROME_NO_SANDBOX=1 重试（会关闭 Chrome 沙箱，只在可信环境用）。" : ""}`,
      );
    }
  }

  /** 隔离上下文：不共享 Cookie / 缓存 / localStorage，只共享浏览器进程。 */
  async createContext(): Promise<string> {
    const result = await this.connection.send<{ browserContextId: string }>(
      "Target.createBrowserContext",
      {},
      CONTEXT_TIMEOUT_MS,
    );
    if (!result.browserContextId) throw new Error("Chrome 没有给出隔离上下文");
    return result.browserContextId;
  }

  async disposeContext(contextId: string): Promise<void> {
    if (this.closed) return;
    await this.connection
      .send("Target.disposeBrowserContext", { browserContextId: contextId }, CONTEXT_TIMEOUT_MS)
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.connection.close();
    // 一次性实例：直接 SIGKILL。SIGTERM 偶尔会让 Chrome 卡住不退，子进程的管道就一直吊着事件循环，
    // 整个测试进程（或桌面端）永远退不出去。unref 再兜一层：真卡住了也不拦着进程退出。
    this.child.kill("SIGKILL");
    this.child.unref?.();
    await delay(50);
    rmSync(this.profile, { recursive: true, force: true });
  }

  /** 进程退出钩子里用：只能同步，不能 await。 */
  killSync(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.kill("SIGKILL");
    } catch {
      // 已退出
    }
    try {
      rmSync(this.profile, { recursive: true, force: true });
    } catch {
      // 临时目录已被清理
    }
  }

  /** 排障用：Chrome 的 stderr 尾巴。 */
  stderrTail(): string {
    return this.stderr.join("").slice(-600);
  }
}

export class ChromePage {
  readonly blockedRequests: string[] = [];
  /** 页面脚本抛出的异常与 console.error（自检用；导出只管画面，不管报错）。 */
  readonly pageErrors: string[] = [];
  private readonly requests = new Map<string, string>();

  private readonly browser: Browser;
  private readonly sessionId: string;
  private readonly contextId: string;
  /** 一次性实例：关闭页面时连浏览器进程一起收掉 */
  private readonly owned: boolean;
  /** 浏览器进程启动耗时（复用命中为 0） */
  readonly launchMs: number;
  /** 建立隔离上下文 + 页面目标 + 调试会话的耗时 */
  readonly contextMs: number;
  /** 导航 + 资源就绪 + 冻结虚拟时间与动画的耗时 */
  prepareMs = 0;

  private closing?: Promise<void>;
  private released = false;
  private releaseHook?: () => void;
  /** 事件退订：关闭页面时一次性清掉，避免监听器随自检次数累积 */
  private readonly unsubscribes: Array<() => void> = [];
  private shotRetries = 0;
  private shotCdpMs = 0;
  private shotDecodeMs = 0;

  private constructor(
    browser: Browser,
    sessionId: string,
    contextId: string,
    owned: boolean,
    launchMs: number,
    contextMs: number,
  ) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.contextId = contextId;
    this.owned = owned;
    this.launchMs = launchMs;
    this.contextMs = contextMs;
  }

  /** 一次性打开：自己起浏览器、用完连进程一起关掉（集成测试与回退路径用）。 */
  static async open(url: string, options: ChromeOptions): Promise<ChromePage> {
    const browser = await Browser.launch({
      chromePath: options.chromePath,
      ...(options.noSandbox === undefined ? {} : { noSandbox: options.noSandbox }),
    });
    try {
      return await ChromePage.openIn(browser, url, options, true);
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  /**
   * 优先复用同进程内的 Chrome 进程：每次任务独立上下文。
   * 隔离上下文不可用 / 初始化失败时自动退回一次性实例（不共享默认上下文）。
   */
  static request(url: string, options: ChromeOptions): Promise<ChromePage> {
    return BrowserManager.shared().request(url, options);
  }

  /** 管理器用：在共享浏览器里开一个隔离上下文的页面，并挂上释放回调。 */
  static async openInShared(
    browser: Browser,
    url: string,
    options: ChromeOptions,
    onRelease: () => void,
  ): Promise<ChromePage> {
    const page = await ChromePage.openIn(browser, url, options, false);
    page.onRelease(onRelease);
    return page;
  }

  private static async openIn(
    browser: Browser,
    url: string,
    options: ChromeOptions,
    owned: boolean,
  ): Promise<ChromePage> {
    const contextStartedAt = Date.now();
    const contextId = await browser.createContext();
    try {
      const target = await browser.connection.send<{ targetId: string }>(
        "Target.createTarget",
        { url: "about:blank", browserContextId: contextId },
        CONTEXT_TIMEOUT_MS,
      );
      const attached = await browser.connection.send<{ sessionId: string }>(
        "Target.attachToTarget",
        { targetId: target.targetId, flatten: true },
        CONTEXT_TIMEOUT_MS,
      );
      if (!attached.sessionId) throw new Error("Chrome 没有给出页面调试会话");
      const page = new ChromePage(
        browser,
        attached.sessionId,
        contextId,
        owned,
        browser.consumeLaunchMs(),
        Date.now() - contextStartedAt,
      );
      page.wireLifecycle();
      await page.prepare(url, options.width, options.height, options.signal);
      return page;
    } catch (error) {
      await browser.disposeContext(contextId);
      throw error;
    }
  }

  private send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
    return this.browser.connection.send<T>(method, params, timeoutMs, this.sessionId);
  }

  private once(method: string, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    return this.browser.connection.once(method, timeoutMs, this.sessionId);
  }

  private async prepare(url: string, width: number, height: number, signal?: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    this.wireNetwork();
    this.wireErrors();

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("导出已取消"));
        return;
      }
      onAbort = () => reject(new Error("导出已取消"));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => undefined);

    try {
      await Promise.race([
        aborted,
        (async () => {
          await this.send("Page.enable");
          await this.send("Runtime.enable");
          await this.send("Log.enable");
          await this.send("Network.enable");
          // 导出环境没有外网：拦掉一切 http(s) / ws(s) 请求（页面只能用项目内的相对路径）
          await this.send("Network.setBlockedURLs", { urls: ["http://*", "https://*", "ws://*", "wss://*"] });
          await this.send("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // 标记导出 / 自检渲染环境：作品 HTML 里的播放运行时（src/viewer/player-runtime.ts）据此跳过
          // 控制栏与自动播放，保证成片画面干净、时间轴只由渲染器驱动
          await this.send("Page.addScriptToEvaluateOnNewDocument", {
            source: "try { window.__FF_RENDER__ = true; } catch (error) {}",
          });
          const loaded = this.once("Page.loadEventFired");
          const navigated = await this.send<{ errorText?: string }>("Page.navigate", { url });
          if (navigated.errorText) throw new Error(`页面打不开（${navigated.errorText}）：${url}`);
          await loaded;
          await this.evaluate(READY_SCRIPT);
          // 冻结时钟；再把加载期间已经跑了一段的动画全部暂停、拨回起点
          await this.send("Emulation.setVirtualTimePolicy", { policy: "pause" });
          await this.evaluate(FREEZE_ANIMATIONS);
        })(),
      ]);
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      this.prepareMs = Date.now() - startedAt;
    }
  }

  /** 页面目标被关掉 / 崩掉时释放引用，交给管理器回收浏览器。 */
  private wireLifecycle(): void {
    this.unsubscribes.push(this.browser.connection.onEvent((method, params) => {
      if (method !== "Target.detachedFromTarget") return;
      const target = (params as { sessionId?: string } | undefined)?.sessionId;
      if (target !== this.sessionId || this.closing !== undefined) return;
      if (this.pageErrors.length < MAX_PAGE_ERRORS) this.pageErrors.push("页面已被关闭（调试目标 detached）");
      void this.close();
    }));
  }

  /** requestWillBeSent 记 URL，loadingFailed(blockedbyclient) 时才知道拦了谁。 */
  private wireNetwork(): void {
    this.unsubscribes.push(this.browser.connection.onEvent((method, params, sessionId) => {
      if (sessionId !== this.sessionId) return;
      if (method === "Network.requestWillBeSent") this.requests.set(params.requestId, params.request.url);
      if (method === "Network.loadingFailed" && params.blockedReason === "blockedbyclient") {
        const blocked = this.requests.get(params.requestId);
        if (blocked && !this.blockedRequests.includes(blocked)) this.blockedRequests.push(blocked);
      }
    }));
  }

  /** 未捕获异常 + console.error + 日志里的 error：自检工具要把"控制台有没有报错"告诉模型。 */
  private wireErrors(): void {
    const push = (text: unknown): void => {
      const line = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (line && this.pageErrors.length < MAX_PAGE_ERRORS) this.pageErrors.push(line);
    };
    this.unsubscribes.push(this.browser.connection.onEvent((method, params, sessionId) => {
      if (sessionId !== this.sessionId) return;
      if (method === "Runtime.exceptionThrown") {
        push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "页面脚本异常");
      } else if (method === "Log.entryAdded" && params.entry?.level === "error") {
        push(params.entry.text);
      } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        push((params.args ?? []).map((arg: { value?: unknown; description?: string }) => arg.value ?? arg.description ?? "").join(" "));
      }
    }));
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(`页面脚本出错：${result.exceptionDetails.text}`);
    return result.result.value;
  }

  info(): Promise<PageInfo> {
    return this.evaluate<PageInfo>(INFO_SCRIPT);
  }

  /**
   * 把动画时间轴定位到 `ms`（暂停 + 设置播放头）。每帧截图前调用一次，
   * 这样第 n 帧画的就一定是 `n / fps` 那一瞬间的画面，而不是"合成线程跑到了哪"。
   */
  async seek(ms: number): Promise<void> {
    await this.evaluate(seekScript(Math.max(0, Math.round(ms))));
  }

  /** 虚拟时间前进 ms 毫秒，等预算耗尽。 */
  async advance(ms: number): Promise<void> {
    const expired = this.once("Emulation.virtualTimeBudgetExpired");
    await this.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: ms });
    await expired;
  }

  /** 截图耗时拆解：长尾重试 / CDP 等待 / 解码各自多少。 */
  stats(): ShotStats {
    return { retries: this.shotRetries, cdpMs: this.shotCdpMs, decodeMs: this.shotDecodeMs };
  }

  /**
   * 并行渲染的稳定性检查：截图重试会 micro-nudge 虚拟时间（`SHOT_NUDGE_MS`），
   * 这一页的计时器状态就可能和串行结果分叉——交给上层回退串行，不在并行里带病继续。
   */
  stabilityIssue(): string | undefined {
    return this.shotRetries > 0 ? "截图重试导致虚拟时间偏移" : undefined;
  }

  /** 浏览器 / 上下文 / 导航耗时拆解：让调用方知道这次是复用进程还是新建。 */
  diagnostics(): PageTimingBreakdown {
    return {
      model: this.owned ? "one-shot" : "shared",
      launchMs: this.launchMs,
      contextMs: this.contextMs,
      prepareMs: this.prepareMs,
      shots: this.stats(),
    };
  }

  /**
   * 截一帧。
   *
   * 从合成器表面取（`fromSurface`）。动画被暂停之后页面可能彻底静下来，合成器偶尔不给新帧，
   * 这一路会一直等到超时——此时推进极小一步虚拟时间逼一次 BeginFrame 再取。
   *
   * **不用 `fromSurface: false` 兜底**：它按 2 倍尺寸取图（640×360 的视口出来是 1280×720），
   * 混进成片会静默产出错误分辨率，比失败更糟。实在取不到帧就如实报错。
   *
   * 传 `clip` 时只取该矩形区域，按页面像素（CSS px）给出；用于自检把疑似问题处放大看，
   * 不改变 `fromSurface` 的语义，所以不会引入 2 倍尺寸的问题。
   */
  async screenshot(options: { quality?: number; clip?: { x: number; y: number; width: number; height: number } } = {}): Promise<Buffer> {
    const extra: Record<string, unknown> = {};
    if (process.env.FF_SHOT_OPTIMIZE === "1") extra.optimizeForSpeed = true;
    if (options.clip !== undefined) extra.clip = { ...options.clip, scale: 1 };
    if (process.env.FF_SHOT_NUDGE === "1") await this.evaluate("document.body ? document.body.offsetHeight : 0");
    if (process.env.FF_SHOT_NUDGE === "2") await this.send("Page.bringToFront");
    const capture = async (fromSurface: boolean, timeoutMs: number): Promise<Buffer> => {
      const cdpStartedAt = Date.now();
      const shot = await this.send<{ data: string }>(
        "Page.captureScreenshot",
        { format: "jpeg", quality: options.quality ?? 95, fromSurface, ...extra },
        timeoutMs,
      );
      this.shotCdpMs += Date.now() - cdpStartedAt;
      const decodeStartedAt = Date.now();
      const buffer = Buffer.from(shot.data, "base64");
      this.shotDecodeMs += Date.now() - decodeStartedAt;
      return buffer;
    };
    // 调试开关：直接走渲染进程画面（注意它按 2 倍尺寸取图，只适合排查，不要用于正常导出）
    if (process.env.FF_SHOT_FROM_SURFACE === "0") return capture(false, CALL_TIMEOUT_MS);
    try {
      return await capture(true, shotTimeoutMs());
    } catch (error) {
      if (this.closing !== undefined) throw error;
    }
    // 合成器没给新帧：推进极小一步逼一次 BeginFrame，再取一次
    this.shotRetries += 1;
    await this.advance(SHOT_NUDGE_MS).catch(() => undefined);
    return capture(true, shotTimeoutMs());
  }

  /** 管理器用：关闭页面后回调，用来归还引用并按需回收浏览器。 */
  onRelease(hook: () => void): void {
    this.releaseHook = hook;
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      for (const off of this.unsubscribes.splice(0)) off();
      const hook = this.releaseHook;
      this.releaseHook = undefined;
      if (this.owned) await this.browser.close();
      else await this.browser.disposeContext(this.contextId);
      if (this.released) return;
      this.released = true;
      hook?.();
    })();
    return this.closing;
  }

  /** 排障用：Chrome 的 stderr 尾巴。 */
  stderrTail(): string {
    return this.browser.stderrTail();
  }
}

interface ManagedBrowser {
  browser?: Browser;
  launching?: Promise<Browser>;
  refs: number;
  idle?: NodeJS.Timeout;
}

const IDLE_CLOSE_MS = (): number => {
  const value = Number(process.env.FF_BROWSER_IDLE_MS ?? 60_000);
  return Number.isFinite(value) && value >= 0 ? value : 60_000;
};
const reuseEnabled = (): boolean => process.env.FF_BROWSER_REUSE !== "0";

/**
 * 浏览器复用：同一进程内按「Chrome 路径 + 启动参数」分组共用一个浏览器进程。
 *
 * - 只复用进程，不复用页面 / DOM / 缓存 / Cookie / 本地存储（每次任务独立上下文）。
 * - 最后一个页面释放后空闲 N 秒回收（`FF_BROWSER_IDLE_MS`，默认 60s）。
 * - 并发获取时合并启动请求，不会同时起两个 Chrome。
 * - 取消单个任务只销毁它自己的上下文，不影响别的任务。
 * - 进程退出 / SIGINT / SIGTERM 时同步杀掉子进程，不留孤儿。
 */
export class BrowserManager {
  private static instance: BrowserManager | undefined;
  private readonly entries = new Map<string, ManagedBrowser>();
  private exitHooked = false;

  static shared(): BrowserManager {
    BrowserManager.instance ??= new BrowserManager();
    return BrowserManager.instance;
  }

  private keyOf(options: BrowserLaunchOptions): string {
    return `${options.chromePath}\u0000${options.noSandbox ? "1" : "0"}\u0000${gpuEnabled(options.gpu) ? "1" : "0"}`;
  }

  async request(url: string, options: ChromeOptions): Promise<ChromePage> {
    if (options.disableReuse === true || !reuseEnabled()) return ChromePage.open(url, options);
    try {
      return await this.openShared(url, options);
    } catch (error) {
      // 用户取消不算浏览器不可用：不该再起一个新进程
      if (options.signal?.aborted) throw error;
      return ChromePage.open(url, options);
    }
  }

  private async openShared(url: string, options: ChromeOptions): Promise<ChromePage> {
    const launch: BrowserLaunchOptions = {
      chromePath: options.chromePath,
      ...(options.noSandbox === undefined ? {} : { noSandbox: options.noSandbox }),
    };
    const key = this.keyOf(launch);
    const browser = await this.browserFor(key, launch);
    const entry = this.entries.get(key);
    if (!entry) throw new Error("浏览器复用状态丢失");
    if (entry.idle) {
      clearTimeout(entry.idle);
      entry.idle = undefined;
    }
    entry.refs += 1;
    const release = (): void => {
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs === 0) this.scheduleIdle(key, entry);
    };
    try {
      return await ChromePage.openInShared(browser, url, options, release);
    } catch (error) {
      release();
      throw error;
    }
  }

  private async browserFor(key: string, launch: BrowserLaunchOptions): Promise<Browser> {
    const existing = this.entries.get(key);
    if (existing?.browser && !existing.browser.isClosed) return existing.browser;
    if (existing?.launching) return existing.launching;
    if (existing?.idle) {
      clearTimeout(existing.idle);
      existing.idle = undefined;
    }
    const entry: ManagedBrowser = existing ?? { refs: 0 };
    entry.browser = undefined;
    this.entries.set(key, entry);
    this.hookExit();
    const launching = Browser.launch(launch).then(
      (browser) => {
        entry.browser = browser;
        entry.launching = undefined;
        return browser;
      },
      (error: unknown) => {
        entry.launching = undefined;
        if (entry.refs === 0) this.entries.delete(key);
        throw error;
      },
    );
    entry.launching = launching;
    return launching;
  }

  private scheduleIdle(key: string, entry: ManagedBrowser): void {
    if (entry.idle) clearTimeout(entry.idle);
    const browser = entry.browser;
    const timer = setTimeout(() => {
      // 定时器可能早于浏览器被替换（崩溃重建）：只回收它对应的那一个实例
      if (entry.idle !== timer) return;
      entry.idle = undefined;
      if (entry.refs > 0) return;
      if (this.entries.get(key) === entry) this.entries.delete(key);
      void browser?.close();
    }, IDLE_CLOSE_MS());
    // 空闲回收不能让 CLI / 测试进程吊着不退出
    timer.unref?.();
    entry.idle = timer;
  }

  /** 进程退出时同步清理：`exit` 钩子里只能同步调用。 */
  private hookExit(): void {
    if (this.exitHooked) return;
    this.exitHooked = true;
    process.once("exit", () => this.killAllSync());
    // node --test 自带信号处理，别和测试进程抢
    if (process.env.NODE_TEST_CONTEXT) return;
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        this.killAllSync();
        process.kill(process.pid, signal);
      });
    }
  }

  private killAllSync(): void {
    for (const entry of this.entries.values()) {
      if (entry.idle) clearTimeout(entry.idle);
      entry.browser?.killSync();
    }
    this.entries.clear();
  }

  /** MCP 输入结束 / CLI 收尾 / Viewer 停止时主动关掉所有浏览器。 */
  async closeAll(): Promise<void> {
    const closing: Array<Promise<void>> = [];
    for (const entry of this.entries.values()) {
      if (entry.idle) clearTimeout(entry.idle);
      if (entry.browser) closing.push(entry.browser.close());
    }
    this.entries.clear();
    await Promise.all(closing);
  }

  /** 诊断：当前复用中的浏览器数量与引用数。 */
  stats(): { browsers: number; refs: number } {
    let refs = 0;
    let browsers = 0;
    for (const entry of this.entries.values()) {
      refs += entry.refs;
      if (entry.browser) browsers += 1;
    }
    return { browsers, refs };
  }
}

/** 共享浏览器管理器（MCP / Viewer / CLI 同一进程内共用）。 */
export const browserManager = (): BrowserManager => BrowserManager.shared();

/** 收尾：关掉所有复用中的浏览器（MCP 输入结束、CLI 退出、Viewer 停止时调用）。 */
export const closeAllBrowsers = (): Promise<void> => BrowserManager.shared().closeAll();
