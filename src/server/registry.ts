/**
 * 会话注册表：按 sessionId 管 Session 的生命周期。
 *
 * 空闲回收：SSE 流断开、长时间没有请求都不代表会话结束（用户可能只是关着标签页），
 * 所以回收条件是"没有任何订阅者 + 空闲超过 idleMs"，回收前先 close()（flush JSONL）。
 */
import { Session, type SessionOptions } from "../agent/session.ts";

export interface SessionRegistryOptions {
  /** 没有订阅者且空闲超过这个时间就回收；默认 30 分钟 */
  idleMs?: number;
  /** 回收扫描间隔；默认 60 秒 */
  sweepMs?: number;
}

interface Entry {
  session: Session;
  subscribers: number;
  lastTouched: number;
}

export class SessionRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly idleMs: number;
  private readonly timer: NodeJS.Timeout;

  constructor(options: SessionRegistryOptions = {}) {
    this.idleMs = options.idleMs ?? 30 * 60_000;
    this.timer = setInterval(() => void this.sweep(), options.sweepMs ?? 60_000);
    this.timer.unref?.();
  }

  async open(id: string, options: Omit<SessionOptions, "sessionId">): Promise<Session> {
    const existing = this.entries.get(id);
    if (existing) {
      existing.lastTouched = Date.now();
      return existing.session;
    }
    const session = await Session.open({ ...options, sessionId: id });
    this.entries.set(id, { session, subscribers: 0, lastTouched: Date.now() });
    return session;
  }

  get(id: string): Session | undefined {
    const entry = this.entries.get(id);
    if (entry) entry.lastTouched = Date.now();
    return entry?.session;
  }

  /** 取不到就 404 抛错，由路由层转成 HTTP 响应。 */
  require(id: string): Session {
    const session = this.get(id);
    if (!session) throw new HttpError(404, `会话不存在或已回收：${id}`);
    return session;
  }

  attach(id: string): void {
    const entry = this.entries.get(id);
    if (entry) {
      entry.subscribers++;
      entry.lastTouched = Date.now();
    }
  }

  detach(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.subscribers = Math.max(0, entry.subscribers - 1);
    entry.lastTouched = Date.now();
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  async close(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    await entry.session.close();
    return true;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.close(id)));
    clearInterval(this.timer);
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (entry.subscribers > 0 || entry.session.isRunning) continue;
      if (now - entry.lastTouched < this.idleMs) continue;
      await this.close(id);
    }
  }
}

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}
