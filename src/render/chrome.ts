/**
 * 无头 Chrome + CDP（render-design-v0 §7.1）。只用 Node 自带的 WebSocket，不引新依赖。
 *
 * 逐帧截图靠 **CDP 虚拟时间**：`Emulation.setVirtualTimePolicy` 冻结时钟，每帧只推进 1000/fps 毫秒，
 * 再 `Page.captureScreenshot`。CSS 动画 / transition、定时器、`Date.now` / `performance.now` 都跟着虚拟时间走，
 * 所以不需要页面实现 `window.__ff` 也能确定性出帧。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LAUNCH_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = Number(process.env.FF_CDP_TIMEOUT_MS ?? 30_000);
/** 页面报错只留前 N 条：自检要的是"有没有、第一条是什么"，不是完整日志。 */
const MAX_PAGE_ERRORS = 20;

export interface PageInfo {
  /** 页面实现了 `window.__ff.meta` 时给出（render-design §3） */
  ffMeta?: {
    width?: number;
    height?: number;
    fps?: number;
    durationMs?: number;
    audio?: {
      voice?: Array<{ sceneId?: string; path: string; startMs: number; durationMs?: number }>;
      music?: { path: string; gainDb?: number };
    };
  };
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

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome 无响应（${method} 超过 ${CALL_TIMEOUT_MS / 1000}s）`));
      }, CALL_TIMEOUT_MS);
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
  const attr = Number((document.documentElement && document.documentElement.dataset.durationMs) || (document.body && document.body.dataset.durationMs) || 0);
  let end = 0;
  for (const animation of document.getAnimations()) {
    const timing = animation.effect && animation.effect.getComputedTiming();
    if (timing && Number.isFinite(timing.endTime) && timing.endTime > end) end = timing.endTime;
  }
  return { ffMeta: ff, explicitDurationMs: attr > 0 ? attr : undefined, animationEndMs: end };
})()`;

const RESET_ANIMATIONS = `document.getAnimations().forEach((animation) => { try { animation.currentTime = 0; } catch (error) {} }); true`;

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
          const loaded = connection.once("Page.loadEventFired");
          const navigated = await connection.send("Page.navigate", { url });
          if (navigated.errorText) throw new Error(`页面打不开（${navigated.errorText}）：${url}`);
          await loaded;
          await page.evaluate(READY_SCRIPT);
          // 冻结时钟，并把加载期间已经跑了一段的 CSS 动画拨回起点
          await connection.send("Emulation.setVirtualTimePolicy", { policy: "pause" });
          await page.evaluate(RESET_ANIMATIONS);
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

  /** 虚拟时间前进 ms 毫秒，等预算耗尽。 */
  async advance(ms: number): Promise<void> {
    const expired = this.connection.once("Emulation.virtualTimeBudgetExpired");
    await this.connection.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: ms });
    await expired;
  }

  async screenshot(options: { quality?: number } = {}): Promise<Buffer> {
    const extra: Record<string, unknown> = {};
    if (process.env.FF_SHOT_OPTIMIZE === "1") extra.optimizeForSpeed = true;
    if (process.env.FF_SHOT_FROM_SURFACE === "0") extra.fromSurface = false;
    if (process.env.FF_SHOT_NUDGE === "1") await this.evaluate("document.body ? document.body.offsetHeight : 0");
    if (process.env.FF_SHOT_NUDGE === "2") await this.connection.send("Page.bringToFront");
    const shot = await this.connection.send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: options.quality ?? 95,
      ...extra,
    });
    return Buffer.from(shot.data, "base64");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.connection.close();
    this.process.kill();
    await new Promise((resolve) => setTimeout(resolve, 50));
    rmSync(this.profile, { recursive: true, force: true });
  }

  /** 排障用：Chrome 的 stderr 尾巴。 */
  stderrTail(): string {
    return this.stderr.join("").slice(-600);
  }
}
