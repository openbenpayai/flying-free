/**
 * `studioStore.ts`：首屏 bootstrap、项目快照刷新（单飞 + 防过期）、工作目录、项目 CRUD、选稿、密钥。
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { bootstrapBody, endpoint, json, projectSnapshot, projectSummary, stubFetch } from "../test/helpers.ts";
import { useStudioStore } from "./studioStore.ts";

const store = () => useStudioStore.getState();

describe("studioStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  describe("bootstrap", () => {
    test("一次性把设置 / 项目 / 模型 / 端点 / 密钥 / 工具放进 store", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      expect(store().loading).toBe(false);
      expect(store().settings?.workCwd).toBe("/work");
      expect(store().projects).toHaveLength(1);
      expect(store().project?.project.id).toBe("p1");
      expect(store().models[0]?.name).toBe("deepseek-chat");
      expect(store().endpoints[0]?.id).toBe("deepseek");
      expect(store().endpoints[0]?.key.set).toBe(true);
      expect(store().tools.map((tool) => tool.name)).toEqual(["read_file", "write_file"]);
    });

    test("失败：error 带服务端文案，loading 归 false", async () => {
      stubFetch(() => json({ error: "后端没起" }, 502));
      await store().bootstrap();
      expect(store().error).toBe("后端没起");
      expect(store().loading).toBe(false);
    });
  });

  describe("refreshProject", () => {
    test("按当前项目 id 拉快照并替换", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() => json(projectSnapshot({ page: "index.html", files: [] })));
      await store().refreshProject();
      expect(store().project?.page).toBe("index.html");
      expect(store().refreshing).toBe(false);
    });

    test("单飞：并发刷新只发一次请求", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      let resolveFetch: ((response: Response) => void) | undefined;
      const fetchMock = stubFetch(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );

      const first = store().refreshProject();
      const second = store().refreshProject();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      resolveFetch?.(json(projectSnapshot()));
      await Promise.all([first, second]);
      expect(store().refreshing).toBe(false);
    });

    test("拉取失败时保留上一次的数据（界面不闪空）", async () => {
      stubFetch(() => json(bootstrapBody({ project: projectSnapshot({ page: "index.html" }) })));
      await store().bootstrap();

      stubFetch(() => json({ error: "项目不存在" }, 404));
      await store().refreshProject();
      expect(store().project?.page).toBe("index.html");
    });

    test("没有项目时直接返回，不发请求", async () => {
      stubFetch(() => json(bootstrapBody({ settings: { ...bootstrapBody().settings, projectId: null }, project: null })));
      await store().bootstrap();

      const fetchMock = stubFetch(() => json(projectSnapshot()));
      await store().refreshProject();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("工作目录", () => {
    test("setWorkCwd：PATCH 设置后重拉项目列表，并清掉当前项目", async () => {
      stubFetch((url, init) => {
        if (String(url) === "/api/settings" && init?.method === "PATCH") {
          return json({ ...bootstrapBody().settings, workCwd: "/other", projectId: null });
        }
        if (String(url) === "/api/projects") return json({ projects: [projectSummary({ id: "p9", title: "别的项目" })] });
        return json(bootstrapBody());
      });

      await store().setWorkCwd("/other");
      expect(store().settings?.workCwd).toBe("/other");
      expect(store().project).toBe(null);
      expect(store().projects.map((project) => project.id)).toEqual(["p9"]);
    });
  });

  describe("项目", () => {
    test("startNewProject：只清空当前项目并进入草稿态，不发任何请求", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();
      const fetchMock = stubFetch(() => json(bootstrapBody()));

      store().startNewProject();

      expect(store().drafting).toBe(true);
      expect(store().project).toBe(null);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("materializeProject：首次生成时用输入建项目，退出草稿态、返回 id，并立刻拉快照", async () => {
      stubFetch((url, init) => {
        if (String(url) === "/api/projects" && init?.method === "POST") {
          expect(JSON.parse(String(init.body))).toEqual({ title: "做一页咖啡落地页" });
          return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
        }
        if (String(url) === "/api/settings") return json({ ...bootstrapBody().settings, projectId: "p-new" });
        if (String(url) === "/api/projects/p-new") {
          return json(projectSnapshot({ project: projectSummary({ id: "p-new", title: "做一页咖啡落地页" }) }));
        }
        if (String(url) === "/api/projects") return json({ projects: [projectSummary({ id: "p-new", title: "做一页咖啡落地页" })] });
        return json(bootstrapBody());
      });
      store().startNewProject();

      const id = await store().materializeProject("做一页咖啡落地页");

      expect(id).toBe("p-new");
      expect(store().drafting).toBe(false);
      expect(store().settings?.projectId).toBe("p-new");
      expect(store().projects.map((project) => project.id)).toContain("p-new");
      // 中栏靠这份快照显示标题，不再停在「未命名项目」
      expect(store().project?.project.id).toBe("p-new");
      expect(store().project?.project.title).toBe("做一页咖啡落地页");
    });

    test("openProject：拉快照 + 写设置的当前项目", async () => {
      stubFetch((url, init) => {
        if (String(url) === "/api/projects/p2") return json(projectSnapshot({ project: projectSummary({ id: "p2", title: "第二个" }) }));
        if (String(url) === "/api/settings" && init?.method === "PATCH") return json({ ...bootstrapBody().settings, projectId: "p2" });
        return json(bootstrapBody());
      });

      await store().openProject("p2");
      expect(store().project?.project.id).toBe("p2");
      expect(store().settings?.projectId).toBe("p2");
    });

    test("renameProject：列表与当前项目一起改", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() => json({ id: "p1", title: "新名字", archived: false }));
      await store().renameProject("p1", "新名字");
      expect(store().projects[0]?.title).toBe("新名字");
      expect(store().project?.project.title).toBe("新名字");
    });

    test("archiveProject：从列表移除；归档的是当前项目时清空它", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() => json({ id: "p1", title: "咖啡新品上市页", archived: true }));
      await store().archiveProject("p1");
      expect(store().projects).toHaveLength(0);
      expect(store().project).toBe(null);
      expect(store().settings?.projectId).toBe(null);
      expect(store().toast).toBe("项目已归档");
    });

    test("selectDraft：写回服务端并更新快照里的 drafts", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() => json({ drafts: { versions: [{ id: "a", name: "暖调" }], selected: "a" } }));
      await store().selectDraft("a");
      expect(store().project?.drafts).toMatchObject({ selected: "a" });
    });
  });

  describe("设置", () => {
    test("setDefaultModel / toggleTool 写设置", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() => json({ ...bootstrapBody().settings, defaultModel: { provider: "anthropic", model: "claude" } }));
      await store().setDefaultModel("anthropic", "claude");
      expect(store().settings?.defaultModel).toEqual({ provider: "anthropic", model: "claude" });

      stubFetch(() => json({ ...bootstrapBody().settings, disabledTools: ["write_file"] }));
      await store().toggleTool("write_file", false);
      expect(store().settings?.disabledTools).toEqual(["write_file"]);
    });

    test("toggleTool 再打开：把工具从停用列表里去掉", async () => {
      stubFetch(() => json(bootstrapBody({ settings: { ...bootstrapBody().settings, disabledTools: ["write_file", "read_file"] } })));
      await store().bootstrap();

      stubFetch(() => json({ ...bootstrapBody().settings, disabledTools: ["read_file"] }));
      await store().toggleTool("write_file", true);
      expect(store().settings?.disabledTools).toEqual(["read_file"]);
    });

    test("updateAppKeys：把掩码结果写回 store", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      stubFetch(() =>
        json({ ttsKey: { set: true, hint: "9999" }, ttsUrl: "https://tts", webSearchKey: { set: false }, webSearchUrl: "" }),
      );
      await store().updateAppKeys({ ttsKey: "sk-9999" });
      expect(store().appKeys?.ttsKey).toEqual({ set: true, hint: "9999" });
    });

    test("增删改端点后重拉模型与端点列表", async () => {
      stubFetch(() => json(bootstrapBody()));
      await store().bootstrap();

      const fetchMock = stubFetch((url, init) => {
        if (String(url) === "/api/models") return json({ models: [] });
        if (String(url) === "/api/endpoints" && (init?.method ?? "GET") === "GET") return json({ endpoints: [endpoint()] });
        return json({ endpoint: endpoint({ modelId: "deepseek-reasoner" }) });
      });

      const created = await store().createEndpoint({ baseUrl: "https://api.deepseek.com/v1", modelId: "deepseek-chat" });
      expect(created.modelId).toBe("deepseek-reasoner");
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        "/api/endpoints",
        "/api/models",
        "/api/endpoints",
      ]);
      expect(store().endpoints[0]?.id).toBe("deepseek");

      stubFetch((url) => {
        if (String(url) === "/api/models") return json({ models: [] });
        if (String(url) === "/api/endpoints") return json({ endpoints: [] });
        return json(bootstrapBody().settings);
      });
      await store().deleteEndpoint("deepseek");
      expect(store().endpoints).toHaveLength(0);
    });
  });

  test("showToast：2.2s 后自动消失", () => {
    vi.useFakeTimers();
    store().showToast("提示");
    expect(store().toast).toBe("提示");
    vi.advanceTimersByTime(2200);
    expect(store().toast).toBe(null);
    vi.useRealTimers();
  });
});
