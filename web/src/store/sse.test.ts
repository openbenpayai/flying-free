/**
 * `sse.ts`：一条 SSE 的连接状态、帧解析、断线判定、连接代数（generation）守卫。
 *
 * 用假 EventSource 手动推帧，不碰网络。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SessionStream, type SseHandlers } from "./sse.ts";
import { setToken } from "./token.ts";
import { envelope, FakeEventSource, stubEventSource } from "../test/helpers.ts";

const makeHandlers = () => ({
  onOpen: vi.fn(),
  onEvent: vi.fn(),
  onReset: vi.fn(),
  onStateChange: vi.fn(),
  onError: vi.fn(),
});

const connect = (handlers: ReturnType<typeof makeHandlers>) => {
  const stream = new SessionStream("s1", handlers as unknown as SseHandlers);
  stream.connect();
  return { stream, source: FakeEventSource.last() };
};

describe("SessionStream", () => {
  beforeEach(() => {
    stubEventSource();
  });

  test("首连：connecting → 服务端 open 帧带 revision", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);

    expect(source.url).toBe("/api/sessions/s1/events");
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("connecting");

    source.open(7);
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("open");
    expect(handlers.onOpen).toHaveBeenCalledWith({ revision: 7 });
  });

  test("原生 open 事件（没有 data）不调 onOpen", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);
    source.readyState = FakeEventSource.OPEN;
    (source as unknown as { emit: (type: string, event: Event) => void }).emit("open", new Event("open"));
    expect(handlers.onOpen).not.toHaveBeenCalled();
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("open");
  });

  test("data 帧：解析成信封，记录 lastId", () => {
    const handlers = makeHandlers();
    const { stream, source } = connect(handlers);

    source.push(envelope({ type: "text_delta", contentIndex: 0, delta: "你" }));
    expect(handlers.onEvent).toHaveBeenCalledTimes(1);
    expect(handlers.onEvent.mock.calls[0]?.[0]).toMatchObject({ id: 1, event: { type: "text_delta", delta: "你" } });
    expect(stream.lastId).toBe(1);
  });

  test("坏 JSON 帧丢弃，不抛错", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);
    source.onmessage?.(new MessageEvent("message", { data: "{not json" }));
    expect(handlers.onEvent).not.toHaveBeenCalled();
  });

  test("reset 帧：带上 reason / after", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);
    source.reset("buffer_gap", 12);
    expect(handlers.onReset).toHaveBeenCalledWith({ reason: "buffer_gap", after: 12 });
  });

  test("ping 只保活，不触发任何回调", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);
    source.ping();
    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onReset).not.toHaveBeenCalled();
  });

  test("断线：还在重连 → reconnecting；彻底关闭 → closed + 错误提示", () => {
    const handlers = makeHandlers();
    const { source } = connect(handlers);

    source.fail(false);
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("reconnecting");
    expect(handlers.onError).not.toHaveBeenCalled();

    source.fail(true);
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("closed");
    expect(handlers.onError).toHaveBeenCalledWith("事件流已断开");
  });

  test("reconnect：带上 ?after=lastId，并关掉旧连接", () => {
    const handlers = makeHandlers();
    const { stream, source } = connect(handlers);
    const pushed = envelope({ type: "text_delta", contentIndex: 0, delta: "a" });
    source.push(pushed);
    expect(stream.lastId).toBe(pushed.id);

    stream.reconnect();
    expect(source.closed).toBe(true);
    const next = FakeEventSource.last();
    expect(next).not.toBe(source);
    expect(next.url).toBe(`/api/sessions/s1/events?after=${pushed.id}`);
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("reconnecting");
  });

  test("有令牌：EventSource 的 URL 带 token（它不能设请求头），重连时与 after 并存", () => {
    setToken("abc");
    try {
      const handlers = makeHandlers();
      const { stream, source } = connect(handlers);
      expect(source.url).toBe("/api/sessions/s1/events?token=abc");

      source.push(envelope({ type: "text_delta", contentIndex: 0, delta: "a" }));
      stream.reconnect();
      const next = FakeEventSource.last();
      expect(next.url).toBe(`/api/sessions/s1/events?after=${stream.lastId}&token=abc`);
    } finally {
      setToken("");
    }
  });

  test("连接代数：旧流的迟到帧一律丢弃", () => {
    const handlers = makeHandlers();
    const { stream, source } = connect(handlers);
    stream.reconnect();

    source.push(envelope({ type: "text_delta", contentIndex: 0, delta: "旧" }));
    source.reset();
    source.fail(true);

    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onReset).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  test("close 之后 connect() 开不出新连接（generation 已递增），但会清掉 closed 标记", () => {
    const handlers = makeHandlers();
    const { stream, source } = connect(handlers);
    stream.close();

    expect(source.closed).toBe(true);
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("closed");

    // close() 做了 closed = true + generation++；connect() 把 closed 清回 false，但固定传 open(0)，
    // 代数不匹配所以直接 return——静默什么都不做。sessionStore 每次都 new 新实例，走不到这条路径。
    const count = FakeEventSource.instances.length;
    stream.connect();
    expect(FakeEventSource.instances.length).toBe(count);
  });

  test("close → connect → reconnect：第三次能开出来（closed 已被 connect 清掉）", () => {
    const handlers = makeHandlers();
    const { stream } = connect(handlers);
    stream.close();
    stream.connect();
    stream.reconnect();
    expect(FakeEventSource.instances).toHaveLength(2);
    // 刚开出来、还没有 lastEventId，所以是 connecting 而不是 reconnecting
    expect(handlers.onStateChange).toHaveBeenLastCalledWith("connecting");
  });
});
