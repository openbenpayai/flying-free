/**
 * 无头 Chrome + CDP（render-design-v0 §7.1）。只用 Node 自带的 WebSocket，不引新依赖。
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
/** 页面报错只留前 N 条：自检要的是"有没有、第一条是什么"，不是完整日志。 */
const MAX_PAGE_ERRORS = 20;
/** 单帧截图等合成器的时间：正常几毫秒；超了就换一条取图路径，别让整次导出卡死在这里。 */
const SHOT_TIMEOUT_MS = Number(process.env.FF_SHOT_TIMEOUT_MS ?? 3_000);
/** 截图取不到新帧时推进的虚拟时间：极小一点，只为了逼一次 BeginFrame（对 JS 时钟的影响可忽略）。 */
const SHOT_NUDGE_MS = 0.5;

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
}

interface Waiter {
  method: string;
  resolve: (params: unknown) => void;
  reject?: (error: Error) => void;
}

class Connection {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly waiters: Waiter[] = [];
  private readonly listeners: Array<(method: string, params: any) => void> = [];
  private closed: Error | undefined;

  /** 订阅所有事件（不需要应答的）。 */
  onEvent(listener: (method: string, params: any) => void): void {
    this.listeners.push(listener);
  }

  private readonly socket: WebSocket;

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
  }

  private onMessage(raw: string): void {
    let message: { id?: number; method?: string; result?: unknown; error?: { message: string }; params?: unknown };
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
          listener(message.method, message.params);
        } catch {
          // 监听器出错不影响协议
        }
      }
      for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
        const waiter = this.waiters[i] as Waiter & { reject?: (error: Error) => void };
        if (waiter.method !== message.method) continue;
        this.waiters.splice(i, 1);
        waiter.resolve(message.params);
      }
    }
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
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
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method: string, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { method, resolve };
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

export class ChromePage {
  readonly blockedRequests: string[] = [];
  /** 页面脚本抛出的异常与 console.error（自检用；导出只管画面，不管报错）。 */
  readonly pageErrors: string[] = [];
  private readonly requests = new Map<string, string>();
  private closed = false;

  private readonly process: ChildProcess;
  private readonly profile: string;
  private readonly connection: Connection;
  private readonly stderr: string[];

  private constructor(child: ChildProcess, profile: string, connection: Connection, stderr: string[]) {
    this.process = child;
    this.profile = profile;
    this.connection = connection;
    this.stderr = stderr;
  }

  static async open(url: string, options: ChromeOptions): Promise<ChromePage> {
    const profile = mkdtempSync(join(tmpdir(), "ff-chrome-"));
    const args = [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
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
    const stderr: string[] = [];
    const child = spawn(options.chromePath, args, { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString());
      if (stderr.length > 40) stderr.shift();
    });

    const cleanup = (): void => {
      child.kill();
      rmSync(profile, { recursive: true, force: true });
    };
    const onAbort = (): void => cleanup();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    // 取消信号一到就不再等任何一步（否则要等每一步自己的超时）
    const aborted = new Promise<never>((_resolve, reject) => {
      if (options.signal?.aborted) reject(new Error("导出已取消"));
      options.signal?.addEventListener("abort", () => reject(new Error("导出已取消")), { once: true });
    });
    aborted.catch(() => undefined);

    try {
      const portFile = join(profile, "DevToolsActivePort");
      const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
      while (!existsSync(portFile)) {
        if (child.exitCode !== null) {
          throw new Error(`Chrome 启动失败（退出码 ${child.exitCode}）：${stderr.join("").slice(-400)}`);
        }
        if (Date.now() > deadline) throw new Error("Chrome 启动超时");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const port = readFileSync(portFile, "utf8").split("\n")[0]?.trim();
      const target = (await (
        await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT", signal: AbortSignal.timeout(10_000) })
      ).json()) as { webSocketDebuggerUrl?: string };
      if (!target.webSocketDebuggerUrl) throw new Error("Chrome 没有给出调试端点");

      const socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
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
      const connection = new Connection(socket);
      const page = new ChromePage(child, profile, connection, stderr);
      page.wireNetwork();
      page.wireErrors();

      await Promise.race([
        aborted,
        (async () => {
          await connection.send("Page.enable");
          await connection.send("Runtime.enable");
          await connection.send("Log.enable");
          await connection.send("Network.enable");
          // 导出环境没有外网：拦掉一切 http(s) / ws(s) 请求（页面只能用项目内的相对路径）
          await connection.send("Network.setBlockedURLs", { urls: ["http://*", "https://*", "ws://*", "wss://*"] });
          await connection.send("Emulation.setDeviceMetricsOverride", {
            width: options.width,
            height: options.height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // 标记导出 / 自检渲染环境：作品 HTML 里的播放运行时（src/viewer/player-runtime.ts）据此跳过
          // 控制栏与自动播放，保证成片画面干净、时间轴只由渲染器驱动
          await connection.send("Page.addScriptToEvaluateOnNewDocument", {
            source: "try { window.__FF_RENDER__ = true; } catch (error) {}",
          });
          const loaded = connection.once("Page.loadEventFired");
          const navigated = await connection.send("Page.navigate", { url });
          if (navigated.errorText) throw new Error(`页面打不开（${navigated.errorText}）：${url}`);
          await loaded;
          await page.evaluate(READY_SCRIPT);
          // 冻结时钟；再把加载期间已经跑了一段的动画全部暂停、拨回起点
          await connection.send("Emulation.setVirtualTimePolicy", { policy: "pause" });
          await page.evaluate(FREEZE_ANIMATIONS);
        })(),
      ]);
      return page;
    } catch (error) {
      cleanup();
      options.signal?.removeEventListener("abort", onAbort);
      const detail = error instanceof Error ? error.message : String(error);
      const sandbox = /sandbox/i.test(stderr.join(""));
      throw new Error(
        `${detail}${sandbox ? "。Chrome 渲染进程的沙箱初始化失败：受限环境里可以设 FF_CHROME_NO_SANDBOX=1 重试（会关闭 Chrome 沙箱，只在可信环境用）。" : ""}`,
      );
    }
  }

  /** requestWillBeSent 记 URL，loadingFailed(blockedbyclient) 时才知道拦了谁。 */
  private wireNetwork(): void {
    this.connection.onEvent((method, params) => {
      if (method === "Network.requestWillBeSent") this.requests.set(params.requestId, params.request.url);
      if (method === "Network.loadingFailed" && params.blockedReason === "blockedbyclient") {
        const blocked = this.requests.get(params.requestId);
        if (blocked && !this.blockedRequests.includes(blocked)) this.blockedRequests.push(blocked);
      }
    });
  }

  /** 未捕获异常 + console.error + 日志里的 error：自检工具要把"控制台有没有报错"告诉模型。 */
  private wireErrors(): void {
    const push = (text: unknown): void => {
      const line = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (line && this.pageErrors.length < MAX_PAGE_ERRORS) this.pageErrors.push(line);
    };
    this.connection.onEvent((method, params) => {
      if (method === "Runtime.exceptionThrown") {
        push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "页面脚本异常");
      } else if (method === "Log.entryAdded" && params.entry?.level === "error") {
        push(params.entry.text);
      } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        push((params.args ?? []).map((arg: { value?: unknown; description?: string }) => arg.value ?? arg.description ?? "").join(" "));
      }
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.connection.send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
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
    const expired = this.connection.once("Emulation.virtualTimeBudgetExpired");
    await this.connection.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: ms });
    await expired;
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
    if (process.env.FF_SHOT_NUDGE === "2") await this.connection.send("Page.bringToFront");
    const capture = async (fromSurface: boolean, timeoutMs: number): Promise<Buffer> => {
      const shot = await this.connection.send<{ data: string }>(
        "Page.captureScreenshot",
        { format: "jpeg", quality: options.quality ?? 95, fromSurface, ...extra },
        timeoutMs,
      );
      return Buffer.from(shot.data, "base64");
    };
    // 调试开关：直接走渲染进程画面（注意它按 2 倍尺寸取图，只适合排查，不要用于正常导出）
    if (process.env.FF_SHOT_FROM_SURFACE === "0") return capture(false, CALL_TIMEOUT_MS);
    try {
      return await capture(true, SHOT_TIMEOUT_MS);
    } catch (error) {
      if (this.closed) throw error;
    }
    // 合成器没给新帧：推进极小一步逼一次 BeginFrame，再取一次
    await this.advance(SHOT_NUDGE_MS).catch(() => undefined);
    return capture(true, SHOT_TIMEOUT_MS);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.connection.close();
    // 一次性实例：直接 SIGKILL。SIGTERM 偶尔会让 Chrome 卡住不退，子进程的管道就一直吊着事件循环，
    // 整个测试进程（或桌面端）永远退不出去。unref 再兜一层：真卡住了也不拦着进程退出。
    this.process.kill("SIGKILL");
    this.process.unref?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    rmSync(this.profile, { recursive: true, force: true });
  }

  /** 排障用：Chrome 的 stderr 尾巴。 */
  stderrTail(): string {
    return this.stderr.join("").slice(-600);
  }
}
