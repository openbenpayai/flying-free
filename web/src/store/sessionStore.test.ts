/**
 * `sessionStore.ts`：boot / reconcile / send / abort / 选择 / compact 的时序，
 * 以及"结果不明绝不自动重发"的边界。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { envelope, FakeEventSource, json, stubEventSource, stubFetch } from "../test/helpers.ts";
import { useSessionStore } from "./sessionStore.ts";

const store = () => useSessionStore.getState();

const snapshot = (patch: Record<string, unknown> = {}) => ({
  id: "s1",
  revision: 1,
  running: false,
  messages: [],
  pendingChoices: [],
  ...patch,
});

describe("sessionStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
    stubEventSource();
  });

  describe("boot", () => {
    test("没有记住的会话：建会话 → 记 localStorage → 先接流再拉快照", async () => {
      const order: string[] = [];
      stubFetch((url) => {
        order.push(String(url));
        if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
        return json(snapshot());
      });

      await store().boot();

      expect(order[0]).toBe("/api/sessions");
      expect(order[1]).toBe("/api/sessions/s1");
      expect(store().sessionId).toBe("s1");
      expect(store().projectDir).toBe("/tmp/p");
      expect(window.localStorage.getItem("studio:session")).toBe("s1");
      expect(store().loading).toBe(false);
      expect(FakeEventSource.instances).toHaveLength(1);
    });

    test("快照里的历史消息进对话流", async () => {
      stubFetch((url) => {
        if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
        return json(
          snapshot({
            messages: [
              { role: "user", content: "做一页落地页", timestamp: 1 },
              { role: "system", content: "前缀", timestamp: 0 },
            ],
          }),
        );
      });

      await store().boot();
      expect(store().items.map((item) => item.kind)).toEqual(["user"]);
      expect(store().revision).toBe(1);
    });

    test("快照之前到的事件：lastSeq 保住了，但那条 item 会被快照重建覆盖（已知竞态）", async () => {
      let pushed = envelope({ type: "message_start", role: "assistant" });
      stubFetch((url) => {
        if (String(url) === "/api/sessions") {
          return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
        }
        // 流已经接上了、快照还没回来：此时推一条事件
        pushed = envelope({ type: "message_start", role: "assistant" });
        FakeEventSource.last().push(pushed);
        return json(snapshot());
      });

      await store().boot();
      // lastSeq 取较大者：之后的事件不会被当成旧事件丢掉
      expect(store().lastSeq).toBe(pushed.id);
      // 但 connect() 与快照返回之间到达的那条 item 已经被 fromTranscript 重建覆盖，
      // 要等下一次 reset / 对账才补回来（docs/front-design.md §9 记着）
      expect(store().items).toHaveLength(0);
    });

    test("记住的会话还在：直接续上，不新建", async () => {
      window.localStorage.setItem("studio:session", "old");
      const fetchMock = stubFetch(() =>
        json(snapshot({ id: "old", revision: 5, messages: [{ role: "user", content: "做一页落地页", timestamp: 1 }] })),
      );

      await store().boot();

      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/sessions/old"]);
      expect(store().sessionId).toBe("old");
      expect(store().revision).toBe(5);
    });

    test("记住的会话还在但只有 system / note（刷新时白建的空壳）：让服务端按项目接回真正的历史", async () => {
      window.localStorage.setItem("studio:session", "shell");
      const fetchMock = stubFetch((url) => {
        if (String(url) === "/api/sessions/shell") {
          return json(snapshot({ id: "shell", messages: [{ role: "system", content: "前缀", timestamp: 0 }] }));
        }
        if (String(url) === "/api/sessions") {
          return json({ id: "history", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 7, resumed: true });
        }
        return json(
          snapshot({ id: "history", revision: 7, messages: [{ role: "user", content: "做一页落地页", timestamp: 1 }] }),
        );
      });

      await store().boot();

      const created = fetchMock.mock.calls.find(([url]) => String(url) === "/api/sessions");
      expect(JSON.parse(String(created?.[1]?.body))).toEqual({ sessionId: "shell", resume: true });
      expect(store().sessionId).toBe("history");
      expect(store().items.map((item) => item.text)).toEqual(["做一页落地页"]);
    });

    test("记住的会话还在且正在运行（还没有落盘对话）：直接续上，不断流", async () => {
      window.localStorage.setItem("studio:session", "live");
      const fetchMock = stubFetch(() => json(snapshot({ id: "live", running: true })));

      await store().boot();

      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/sessions/live"]);
      expect(store().sessionId).toBe("live");
      expect(store().running).toBe(true);
    });

    test("记住的会话被回收（404）：让服务端按项目从磁盘接回历史，而不是白建空会话", async () => {
      window.localStorage.setItem("studio:session", "gone");
      const fetchMock = stubFetch((url, init) => {
        if (String(url) === "/api/sessions/gone") return json({ error: "会话不存在" }, 404);
        if (String(url) === "/api/sessions") {
          return json({ id: "history", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 7, resumed: true });
        }
        return json(
          snapshot({
            id: "history",
            revision: 7,
            messages: [{ role: "user", content: "做一页落地页", timestamp: 1 }],
          }),
        );
      });

      await store().boot();

      const created = fetchMock.mock.calls.find(([url]) => String(url) === "/api/sessions");
      expect(JSON.parse(String(created?.[1]?.body))).toEqual({ sessionId: "gone", resume: true });
      expect(store().sessionId).toBe("history");
      expect(window.localStorage.getItem("studio:session")).toBe("history");
      // 历史来自服务端接回的 transcript：刷新页面后对话流还在
      expect(store().items.map((item) => item.text)).toEqual(["做一页落地页"]);
    });

    test("没有任何历史：服务端新建空会话", async () => {
      const fetchMock = stubFetch((url) => {
        if (String(url) === "/api/sessions") return json({ id: "new", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
        return json(snapshot({ id: "new" }));
      });

      await store().boot();

      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ resume: true });
      expect(store().sessionId).toBe("new");
      expect(store().items).toHaveLength(0);
    });

    test("切项目（sessionId: null）：不带 localStorage 里那个会话，只按项目接回历史", async () => {
      window.localStorage.setItem("studio:session", "other-project-session");
      const fetchMock = stubFetch((url) => {
        if (String(url) === "/api/sessions") {
          return json({ id: "s2", projectId: "p2", projectDir: "/tmp/p2", model: "m", revision: 3, resumed: true });
        }
        return json(snapshot({ id: "s2", projectId: "p2", projectDir: "/tmp/p2", revision: 3 }));
      });

      await store().boot({ sessionId: null, projectId: "p2" });

      const calls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(calls).toEqual(["/api/sessions", "/api/sessions/s2"]);
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ projectId: "p2", resume: true });
      expect(store().sessionId).toBe("s2");
      expect(store().projectId).toBe("p2");
      expect(window.localStorage.getItem("studio:session")).toBe("s2");
    });

    test("记住的会话属于别的项目：不能拿来当当前项目的对话，交给服务端按项目接回", async () => {
      window.localStorage.setItem("studio:session", "old");
      const fetchMock = stubFetch((url) => {
        if (String(url) === "/api/sessions/old") return json(snapshot({ id: "old", projectId: "p1", revision: 5 }));
        if (String(url) === "/api/sessions") {
          return json({ id: "s2", projectId: "p2", projectDir: "/tmp/p2", model: "m", revision: 1, resumed: true });
        }
        return json(snapshot({ id: "s2", projectId: "p2", projectDir: "/tmp/p2" }));
      });

      await store().boot({ projectId: "p2" });

      expect(store().sessionId).toBe("s2");
      expect(store().projectId).toBe("p2");
      const created = fetchMock.mock.calls.find(([url]) => String(url) === "/api/sessions");
      expect(JSON.parse(String(created?.[1]?.body))).toEqual({ projectId: "p2", sessionId: "old", resume: true });
    });

    test("记住的会话出错（非 404）：进 bootError，不新建", async () => {
      window.localStorage.setItem("studio:session", "old");
      stubFetch(() => json({ error: "炸了" }, 500));

      await store().boot();
      expect(store().bootError).toBe("炸了");
      expect(store().loading).toBe(false);
      expect(store().sessionId).toBe(null);
    });

    test("建会话就失败：bootError + running 归 false", async () => {
      stubFetch(() => json({ error: "后端没起" }, 502));
      await store().boot();
      expect(store().bootError).toBe("后端没起");
      expect(store().running).toBe(false);
    });
  });

  describe("SSE 接线", () => {
    test("open 帧更新 revision 与连接状态；事件进 reducer", async () => {
      stubFetch(() => json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 }));
      await store().boot();
      const source = FakeEventSource.last();

      source.open(9);
      expect(store().revision).toBe(9);
      expect(store().connection).toBe("open");

      source.push(envelope({ type: "run_start", sessionId: "s1", model: "m" }));
      expect(store().running).toBe(true);
    });

    test("reset 帧触发全量对账", async () => {
      let revision = 1;
      stubFetch((url) => {
        if (String(url) === "/api/sessions") return json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 });
        return json(snapshot({ revision, messages: [{ role: "user", content: "补发", timestamp: 1 }] }));
      });
      await store().boot();
      const source = FakeEventSource.last();
      source.open(1);

      revision = 2;
      source.reset();
      await vi.waitFor(() => expect(store().revision).toBe(2));
      expect(store().items.map((item) => item.text)).toEqual(["补发"]);
    });
  });

  describe("reconcile", () => {
    test("revision 没变：只同步 running，不重建 items", async () => {
      const fetchMock = stubFetch(() => json(snapshot({ revision: 4, running: true })));
      useSessionStore.setState({ sessionId: "s1", revision: 4, items: [{ key: "k", kind: "user", text: "保留" }] });

      await store().reconcile();
      expect(store().items.map((item) => item.text)).toEqual(["保留"]);
      expect(store().running).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test("revision 变了：整体重建，lastSeq 取较大者", async () => {
      stubFetch(() =>
        json(
          snapshot({
            revision: 6,
            messages: [
              { role: "user", content: "a", timestamp: 1 },
              { role: "user", content: "b", timestamp: 2 },
            ],
          }),
        ),
      );
      useSessionStore.setState({ sessionId: "s1", revision: 4, lastSeq: 42, items: [{ key: "k", kind: "user", text: "旧" }] });

      await store().reconcile();
      expect(store().items.map((item) => item.text)).toEqual(["a", "b"]);
      expect(store().revision).toBe(6);
      expect(store().lastSeq).toBe(42);
    });

    test("单飞：并发 reconcile 只发一次请求", async () => {
      let resolveFetch: ((response: Response) => void) | undefined;
      const fetchMock = stubFetch(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      useSessionStore.setState({ sessionId: "s1", revision: 1 });

      const first = store().reconcile();
      const second = store().reconcile();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      resolveFetch?.(json(snapshot({ revision: 2 })));
      await Promise.all([first, second]);
      expect(store().revision).toBe(2);
    });

    test("没有 sessionId 时直接返回", async () => {
      const fetchMock = stubFetch(() => json(snapshot()));
      await store().reconcile();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("对账失败只提示，不改状态", async () => {
      stubFetch(() => json({ error: "炸了" }, 500));
      useSessionStore.setState({ sessionId: "s1", revision: 1, items: [{ key: "k", kind: "user", text: "保留" }] });

      await store().reconcile();
      expect(store().toast).toBe("炸了");
      expect(store().items).toHaveLength(1);
    });

    test("会话被回收（404）：重新 boot 让服务端按项目接回历史，而不是停在空对话", async () => {
      const fetchMock = stubFetch((url) => {
        if (String(url) === "/api/sessions/s1") return json({ error: "会话不存在或已回收" }, 404);
        if (String(url) === "/api/sessions") {
          return json({ id: "history", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 9, resumed: true });
        }
        return json(
          snapshot({ id: "history", revision: 9, messages: [{ role: "user", content: "做一页落地页", timestamp: 1 }] }),
        );
      });
      useSessionStore.setState({ sessionId: "s1", projectId: "p", revision: 1, items: [{ key: "k", kind: "user", text: "旧" }] });

      await store().reconcile();

      expect(store().sessionId).toBe("history");
      expect(store().items.map((item) => item.text)).toEqual(["做一页落地页"]);
      const created = fetchMock.mock.calls.find(([url]) => String(url) === "/api/sessions");
      expect(JSON.parse(String(created?.[1]?.body))).toEqual({ projectId: "p", resume: true });
    });
  });

  describe("send", () => {
    test("乐观上屏 + POST；空文本 / 没会话不发", async () => {
      const fetchMock = stubFetch(() => json({ ok: true, running: true }));
      useSessionStore.setState({ sessionId: "s1" });

      await store().send("  做一页落地页  ");
      expect(store().items[0]).toMatchObject({ kind: "user", text: "做一页落地页", pending: true });
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ text: "做一页落地页", policy: "followUp" });

      await store().send("   ");
      await useSessionStore.setState({ sessionId: null });
      await store().send("有文本但没会话");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test("明确被拒（4xx/5xx）：丢弃乐观消息 + Toast", async () => {
      stubFetch(() => json({ error: "会话不存在" }, 404));
      useSessionStore.setState({ sessionId: "s1" });

      await store().send("hi");
      expect(store().items).toHaveLength(0);
      expect(store().toast).toBe("会话不存在");
    });

    test("网络层失败（结果不明）：标未确认，**不自动重发**", async () => {
      const fetchMock = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      });
      vi.stubGlobal("fetch", fetchMock);
      useSessionStore.setState({ sessionId: "s1" });

      await store().send("hi");
      expect(store().items[0]).toMatchObject({ text: "hi", failed: true });
      expect(store().items[0]?.pending).toBe(false);
      expect(store().toast).toBe("发送结果未确认，可手动重试");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test("retryFailed：删掉失败那条再正常发一次", async () => {
      const fetchMock = stubFetch(() => json({ ok: true }));
      useSessionStore.setState({
        sessionId: "s1",
        items: [
          { key: "k1", kind: "user", text: "hi", failed: true },
          { key: "k2", kind: "user", text: "别的" },
        ],
      });

      await store().retryFailed("hi");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const texts = store().items.map((item) => item.text);
      expect(texts).toEqual(["别的", "hi"]);
      expect(store().items[1]).toMatchObject({ pending: true });
    });
  });

  describe("abort / compact", () => {
    test("abort：POST /abort；失败只提示", async () => {
      const fetchMock = stubFetch(() => json({ ok: true }));
      useSessionStore.setState({ sessionId: "s1" });

      await store().abort();
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/sessions/s1/abort");

      stubFetch(() => json({ error: "停止失败" }, 500));
      await store().abort();
      expect(store().toast).toBe("停止失败");
    });

    test("compact：按 compacted 给不同提示", async () => {
      stubFetch(() => json({ ok: true, compacted: true }));
      useSessionStore.setState({ sessionId: "s1" });
      await store().compact();
      expect(store().toast).toBe("已压缩对话");

      stubFetch(() => json({ ok: true, compacted: false }));
      await store().compact();
      expect(store().toast).toBe("对话还不需要压缩");
    });

    test("没会话时 abort / compact / answerChoice 都不发请求", async () => {
      const fetchMock = stubFetch(() => json({ ok: true }));
      useSessionStore.setState({ sessionId: null });

      await store().abort();
      await store().compact();
      await store().answerChoice("c1", ["a"]);
      await store().cancelChoice("c1");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("选择", () => {
    test("answerChoice：先标提交中，成功后等服务端事件", async () => {
      const fetchMock = stubFetch(() => json({ ok: true }));
      useSessionStore.setState({
        sessionId: "s1",
        choices: { c1: { toolCallId: "c1", question: "?", allowMultiple: false, options: [], resolved: false } },
      });

      await store().answerChoice("c1", ["a"]);
      expect(store().choices.c1).toMatchObject({ submitting: true, selectedIds: ["a"] });
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ selectedIds: ["a"] });
    });

    test("answerChoice 失败：取消提交中 + Toast", async () => {
      stubFetch(() => json({ error: "选择已失效" }, 409));
      useSessionStore.setState({
        sessionId: "s1",
        choices: { c1: { toolCallId: "c1", question: "?", allowMultiple: false, options: [], resolved: false } },
      });

      await store().answerChoice("c1", ["a"]);
      expect(store().choices.c1?.submitting).toBe(false);
      expect(store().toast).toBe("选择已失效");
    });

    test("cancelChoice：标记取消并 POST cancel", async () => {
      const fetchMock = stubFetch(() => json({ ok: true }));
      useSessionStore.setState({
        sessionId: "s1",
        choices: { c1: { toolCallId: "c1", question: "?", allowMultiple: false, options: [], resolved: false } },
      });

      await store().cancelChoice("c1");
      expect(store().choices.c1).toMatchObject({ submitting: true, cancelled: true, selectedIds: [] });
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ cancel: true });
    });
  });

  describe("dispose / toast", () => {
    test("dispose：关流、清 localStorage、状态归零", async () => {
      stubFetch(() => json({ id: "s1", projectId: "p", projectDir: "/tmp/p", model: "m", revision: 1 }));
      await store().boot();
      const source = FakeEventSource.last();

      store().dispose();
      expect(source.closed).toBe(true);
      expect(window.localStorage.getItem("studio:session")).toBe(null);
      expect(store().sessionId).toBe(null);
      expect(store().items).toHaveLength(0);
      expect(store().loading).toBe(true);
    });

    test("showToast：2.2s 后自动消失，后一次覆盖前一次", () => {
      vi.useFakeTimers();
      store().showToast("第一条");
      vi.advanceTimersByTime(1000);
      store().showToast("第二条");
      expect(store().toast).toBe("第二条");

      vi.advanceTimersByTime(1500);
      expect(store().toast).toBe("第二条"); // 第一次的定时器已被清掉
      vi.advanceTimersByTime(1000);
      expect(store().toast).toBe(null);
      vi.useRealTimers();
    });
  });
});
