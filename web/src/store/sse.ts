/**
 * 一条 SSE（front-design-v0 §1.1 / §6）：会话事件、导出进度、文件变更都走同一个流。
 *
 * 边界情况（§9）：
 * - 断线由 `EventSource` 自动重连，带 `Last-Event-ID`；服务端缓冲不够时发 `reset`，
 *   我们从 transcript 重建（`onReset`）；
 * - 连接代数（generation）：旧流的迟到回调一律丢弃；
 * - `visibilitychange` / `online` 触发轻量对账（比对 revision）。
 */
import type { SessionEventEnvelope } from "./protocol.ts";
import { withToken } from "./token.ts";

export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

export interface SseHandlers {
  onOpen: (info: { revision: number }) => void;
  onEvent: (envelope: SessionEventEnvelope) => void;
  /** 服务端缓冲有缺口：必须从 transcript 重建 */
  onReset: (info: { reason: string; after: number }) => void;
  onStateChange: (state: ConnectionState) => void;
  onError: (message: string) => void;
}

export class SessionStream {
  private source: EventSource | null = null;
  private generation = 0;
  private closed = false;
  private readonly id: string;
  private readonly handlers: SseHandlers;
  private lastEventId = 0;

  constructor(id: string, handlers: SseHandlers) {
    this.id = id;
    this.handlers = handlers;
  }

  get lastId(): number {
    return this.lastEventId;
  }

  connect(): void {
    this.closed = false;
    this.open(0);
  }

  private open(generation: number): void {
    if (this.closed || generation !== this.generation) return;
    this.handlers.onStateChange(this.lastEventId > 0 ? "reconnecting" : "connecting");
    // EventSource 自己带 Last-Event-ID；首连用 ?after= 让服务端知道我们从 0 开始。
    // EventSource 不能设请求头：访问令牌走查询参数。
    const url = withToken(`/api/sessions/${this.id}/events${this.lastEventId > 0 ? `?after=${this.lastEventId}` : ""}`);
    const source = new EventSource(url);
    this.source = source;

    source.addEventListener("open", (event) => {
      if (generation !== this.generation) return;
      this.handlers.onStateChange("open");
      // 服务端首帧也是 `event: open`（带 revision），和 EventSource 原生的 open 事件同名：
      // 原生事件没有 data，服务端帧有。
      const data = (event as MessageEvent<string>).data;
      if (typeof data === "string" && data.length > 0) {
        const info = safeJson<{ revision?: number }>(data);
        this.handlers.onOpen({ revision: info?.revision ?? 0 });
      }
    });
    source.addEventListener("ping", () => {
      // heartbeat：只用来确认连接还活着
    });
    source.addEventListener("reset", (event) => {
      if (generation !== this.generation) return;
      const info = safeJson<{ reason?: string; after?: number }>((event as MessageEvent<string>).data);
      this.handlers.onReset({ reason: info?.reason ?? "buffer_gap", after: info?.after ?? this.lastEventId });
    });
    source.onmessage = (event) => {
      if (generation !== this.generation) return;
      const envelope = safeJson<SessionEventEnvelope>(event.data);
      if (!envelope) return;
      if (envelope.id > this.lastEventId) this.lastEventId = envelope.id;
      this.handlers.onEvent(envelope);
    };
    source.onerror = () => {
      if (generation !== this.generation) return;
      // EventSource 会自己重连；这里只更新状态。readyState === CLOSED 说明彻底断了。
      if (source.readyState === EventSource.CLOSED) {
        this.handlers.onStateChange("closed");
        this.handlers.onError("事件流已断开");
        return;
      }
      this.handlers.onStateChange("reconnecting");
    };
  }

  /** 手动重连（对账发现 revision 不一致时用）。 */
  reconnect(): void {
    this.generation++;
    this.source?.close();
    this.source = null;
    this.open(this.generation);
  }

  close(): void {
    this.closed = true;
    this.generation++;
    this.source?.close();
    this.source = null;
    this.handlers.onStateChange("closed");
  }
}

const safeJson = <T>(text: string): T | undefined => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};
