/**
 * 输入台（`Composer.tsx`）：发送 / 停止、Enter 与 Ctrl+Enter 两种发送方式、输入法组字、模型选择（真实列表）。
 *
 * 会话链路用假 fetch / 假 EventSource，不碰网络。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Composer } from "./Composer.tsx";
import { formatTemplateBlock } from "./attachments.ts";
import { connectSession, json, projectSnapshot, projectSummary, settings, stubFetch, template } from "../../test/helpers.ts";
import { useSessionStore } from "../../store/sessionStore.ts";
import { useStudioStore } from "../../store/studioStore.ts";
import { useUiStore } from "../../store/uiStore.ts";

const textarea = (): HTMLTextAreaElement => screen.getByRole("textbox") as HTMLTextAreaElement;
const sendButton = (): HTMLButtonElement => screen.getByRole("button", { name: /生成|停止/ }) as HTMLButtonElement;

const seedModels = (patch: Record<string, unknown> = {}): void => {
  act(() => {
    useStudioStore.setState({
      settings: settings() as never,
      models: [
        { provider: "anthropic", providerName: "Anthropic", id: "claude", name: "Claude", baseUrl: "https://api.anthropic.com", contextWindow: 200_000, maxTokens: 8192 },
        { provider: "openai", providerName: "OpenAI", id: "gpt-5", name: "GPT-5", baseUrl: "https://api.openai.com/v1", contextWindow: 400_000, maxTokens: 128_000 },
      ] as never,
      loading: false,
      ...patch,
    });
  });
};

describe("Composer", () => {
  beforeEach(() => {
    // 真机上模型来自 bootstrap；这些用例测的是发送链路，所以默认给一份可用的模型目录
    seedModels();
    connectSession();
    stubFetch(() => json({ ok: true, running: true }));
  });

  test("没连上后端（sessionId 为空、非草稿）时生成按钮禁用", () => {
    useSessionStore.setState({ sessionId: null });
    render(<Composer />);
    expect(sendButton()).toBeDisabled();
  });

  test("草稿态首次生成：先建项目 + 建会话再发消息", async () => {
    const user = userEvent.setup();
    act(() => {
      useStudioStore.setState({ settings: settings() as never, drafting: true, project: null, projects: [], loading: false });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    const fetchMock = stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") {
        return json({ project: { id: "p-new", title: "做一页咖啡落地页", archived: false, createdAt: 1, updatedAt: 1 }, workflow: { stage: "brief", completed: [], artifacts: {} }, page: null, video: null, research: null, drafts: null, files: [] });
      }
      if (String(url) === "/api/projects") return json({ projects: [] });
      if (String(url) === "/api/sessions" && init?.method === "POST") {
        return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", workCwd: "/work", model: "m", provider: "p", revision: 0 });
      }
      if (String(url) === "/api/sessions/s-new") return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", revision: 0, running: false, messages: [], pendingChoices: [] });
      return json({ ok: true, running: true });
    });
    render(<Composer />);

    await user.type(textarea(), "做一页咖啡落地页");
    await user.click(sendButton());

    await vi.waitFor(() => expect(useStudioStore.getState().drafting).toBe(false));
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls).toContain("/api/projects");
    expect(urls.some((url) => url.endsWith("/messages"))).toBe(true);
    expect(useStudioStore.getState().settings?.projectId).toBe("p-new");
  });

  test("空文本不能发送；输入后按钮可用，Enter 发送并清空输入框", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true, running: true }));
    render(<Composer />);

    expect(sendButton()).toBeDisabled();
    await user.type(textarea(), "做一页落地页");
    expect(sendButton()).toBeEnabled();

    await user.keyboard("{Enter}");

    // 乐观发送：消息立刻上屏（pending）
    const state = useSessionStore.getState();
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ kind: "user", text: "做一页落地页", pending: true });
    expect(textarea().value).toBe("");

    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    expect(call).toBeDefined();
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ text: "做一页落地页", policy: "followUp" });
  });

  test("没配模型：点生成先引导去配置，输入内容留在框里", async () => {
    const user = userEvent.setup();
    act(() => {
      useStudioStore.setState({ settings: settings() as never, models: [], loading: false, drafting: true });
      useUiStore.setState({ settingsOpen: false });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    render(<Composer />);

    await user.type(textarea(), "做一页咖啡落地页");
    await user.click(sendButton());

    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe("models");
    expect(textarea().value).toBe("做一页咖啡落地页");
    expect(useStudioStore.getState().toast).toMatch(/还没有可用的模型/);
  });

  test("首次生成失败（会话没建起来）：输入原样留在框里，不会丢", async () => {
    const user = userEvent.setup();
    act(() => {
      useStudioStore.setState({ settings: settings() as never, drafting: true, project: null, projects: [], loading: false });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") return json(projectSnapshot());
      if (String(url) === "/api/projects") return json({ projects: [] });
      // 没有可用模型：建会话被服务端拒掉
      if (String(url) === "/api/sessions") return json({ error: "没有可用模型；先在设置 › 模型 里加一个 LLM 端点" }, 400);
      return json({ ok: true });
    });
    render(<Composer />);

    const demand = "做一页咖啡新品落地页\n首屏要有价格和预约按钮";
    await user.type(textarea(), demand);
    await user.click(sendButton());

    await vi.waitFor(() => expect(textarea().value).toBe(demand));
    expect(useStudioStore.getState().toast).toMatch(/没有可用模型/);
    expect(window.localStorage.getItem("flying-free:composer-draft")).toBe(demand);
  });

  test("刷新页面后没发出去的内容还在（本地草稿）", () => {
    window.localStorage.setItem("flying-free:composer-draft", "写了一半的需求");
    render(<Composer />);
    expect(textarea().value).toBe("写了一半的需求");
    window.localStorage.removeItem("flying-free:composer-draft");
  });

  test("发送成功后本地草稿清掉（不会下次又冒出来）", async () => {
    const user = userEvent.setup();
    render(<Composer />);
    await user.type(textarea(), "发出去的需求");
    expect(window.localStorage.getItem("flying-free:composer-draft")).toBe("发出去的需求");
    await user.click(sendButton());
    await vi.waitFor(() => expect(window.localStorage.getItem("flying-free:composer-draft")).toBe(null));
  });

  test("Shift + Enter 只换行，不发送", async () => {
    const user = userEvent.setup();
    render(<Composer />);
    await user.type(textarea(), "第一行");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await user.type(textarea(), "第二行");

    expect(useSessionStore.getState().items).toHaveLength(0);
    expect(textarea().value).toBe("第一行\n第二行");
  });

  test("输入法组字中的 Enter 不发送", async () => {
    const user = userEvent.setup();
    render(<Composer />);
    await user.type(textarea(), "ni");
    textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));

    expect(useSessionStore.getState().items).toHaveLength(0);
    expect(textarea().value).toBe("ni");
  });

  test("发送按键切到 Ctrl/Cmd + Enter：裸 Enter 换行，带修饰键才发送", async () => {
    const user = userEvent.setup();
    useUiStore.getState().setEnterSend("ctrl");
    render(<Composer />);

    expect(screen.getByText("Ctrl/Cmd + Enter 发送")).toBeInTheDocument();
    expect(textarea().placeholder).toContain("Ctrl/Cmd + Enter");

    await user.type(textarea(), "a");
    await user.keyboard("{Enter}");
    expect(useSessionStore.getState().items).toHaveLength(0);

    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(useSessionStore.getState().items).toHaveLength(1);
  });

  test("运行中按钮变「停止」，点它走 abort 而不是发送", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ ok: true }));
    useSessionStore.setState({ running: true });
    render(<Composer />);

    expect(screen.getByRole("button", { name: /停止/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /停止/ }));

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.endsWith("/abort"))).toBe(true);
    expect(urls.some((url) => url.endsWith("/messages"))).toBe(false);
  });

  test("建议 chip 填入文案：追加到已有内容后面并聚焦", async () => {
    const user = userEvent.setup();
    render(<Composer />);
    await user.type(textarea(), "补充：");
    // 外部写 draftPrompt（Hero 的 chip / 预览的「改这帧」）→ Composer 的 effect 消费掉
    act(() => {
      useUiStore.getState().setDraftPrompt("做一页落地页");
    });

    expect(textarea().value).toBe("做一页落地页 补充：");
    expect(useUiStore.getState().draftPrompt).toBe(null);
  });

  test("模板卡填入示例需求：换一张模板就替换，不叠成两段", () => {
    render(<Composer />);

    act(() => {
      useUiStore.getState().setTemplatePrompt({ id: "event-invite", text: "模板 A 的示例需求" });
    });
    expect(textarea().value).toBe("模板 A 的示例需求");

    act(() => {
      useUiStore.getState().setTemplatePrompt({ id: "data-story", text: "模板 B 的示例需求" });
    });
    expect(textarea().value).toBe("模板 B 的示例需求");
    expect(useUiStore.getState().templatePrompt).toBe(null);
  });

  test("模板卡填入示例需求：用户自己写的描述不动（只换模板，不吃输入）", async () => {
    const user = userEvent.setup();
    render(<Composer />);
    await user.type(textarea(), "我自己写的需求");

    act(() => {
      useUiStore.getState().setTemplatePrompt({ id: "event-invite", text: "模板的示例需求" });
    });

    expect(textarea().value).toBe("我自己写的需求");
    expect(useUiStore.getState().templatePrompt).toBe(null);
  });

  test("草稿态选了模板：输入框上方出现模板条，点 ✕ 取消", async () => {
    const user = userEvent.setup();
    const picked = template();
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        drafting: true,
        project: null,
        projects: [],
        templates: [picked],
        pickedTemplate: picked,
        loading: false,
      });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    render(<Composer />);

    const chip = document.getElementById("templateChip");
    expect(chip).toHaveTextContent("活动邀请卡");
    expect(chip).toHaveTextContent("1:1");

    await user.click(screen.getByRole("button", { name: "取消模板" }));
    expect(useStudioStore.getState().pickedTemplate).toBe(null);
    expect(document.getElementById("templateChip")).toBeNull();
  });

  test("草稿态带模板首次生成：建项目的请求带上 template / canvas", async () => {
    const user = userEvent.setup();
    const picked = template();
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        drafting: true,
        project: null,
        projects: [],
        templates: [picked],
        pickedTemplate: picked,
        loading: false,
      });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    const fetchMock = stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") {
        return json(projectSnapshot({ project: projectSummary({ id: "p-new", title: "市集邀请页", template: "event-invite", canvas: "1:1" }) }));
      }
      if (String(url) === "/api/projects") return json({ projects: [] });
      if (String(url) === "/api/sessions" && init?.method === "POST") {
        return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", workCwd: "/work", model: "m", provider: "p", revision: 0 });
      }
      if (String(url) === "/api/sessions/s-new") return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", revision: 0, running: false, messages: [], pendingChoices: [] });
      return json({ ok: true, running: true });
    });
    render(<Composer />);

    await user.type(textarea(), "市集邀请页");
    await user.click(sendButton());

    await vi.waitFor(() => expect(useStudioStore.getState().drafting).toBe(false));
    const created = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/projects" && init?.method === "POST");
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({ title: "市集邀请页", template: "event-invite", canvas: "1:1" });
    // 建好之后由项目快照接手：输入框上方那条变成只读
    expect(useStudioStore.getState().pickedTemplate).toBe(null);
    expect(document.getElementById("templateChip")).toHaveTextContent("活动邀请卡");
    expect(screen.queryByRole("button", { name: "取消模板" })).toBeNull();
  });

  test("首次生成失败：模板选择还在（重试仍然按模板建项目）", async () => {
    const user = userEvent.setup();
    const picked = template();
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        drafting: true,
        project: null,
        projects: [],
        templates: [picked],
        pickedTemplate: picked,
        loading: false,
      });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") return json(projectSnapshot());
      if (String(url) === "/api/projects") return json({ projects: [] });
      // 没有可用模型：建会话被服务端拒掉
      if (String(url) === "/api/sessions") return json({ error: "没有可用模型；先在设置 › 模型 里加一个 LLM 端点" }, 400);
      return json({ ok: true });
    });
    render(<Composer />);

    await user.type(textarea(), "市集邀请页");
    await user.click(sendButton());

    await vi.waitFor(() => expect(textarea().value).toBe("市集邀请页"));
    expect(useStudioStore.getState().pickedTemplate?.id).toBe("event-invite");
    expect(screen.getByRole("button", { name: "取消模板" })).toBeInTheDocument();
  });

  test("原样发模板的示例需求：项目标题用模板名（不是半句示例文案）", async () => {
    const user = userEvent.setup();
    const picked = template();
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        drafting: true,
        project: null,
        projects: [],
        templates: [picked],
        pickedTemplate: picked,
        loading: false,
      });
    });
    useSessionStore.setState({ sessionId: null, loading: false, bootError: null });
    const fetchMock = stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") return json(projectSnapshot());
      if (String(url) === "/api/projects") return json({ projects: [] });
      if (String(url) === "/api/sessions" && init?.method === "POST") {
        return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", workCwd: "/work", model: "m", provider: "p", revision: 0 });
      }
      if (String(url) === "/api/sessions/s-new") return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", revision: 0, running: false, messages: [], pendingChoices: [] });
      return json({ ok: true, running: true });
    });
    render(<Composer />);
    // 输入框是空的：模板卡把示例需求填进来，用户一个字没改
    act(() => {
      useUiStore.getState().setTemplatePrompt({ id: picked.id, text: picked.prompt });
    });

    await user.click(sendButton());

    await vi.waitFor(() => expect(useStudioStore.getState().drafting).toBe(false));
    const created = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/projects" && init?.method === "POST");
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({ title: "活动邀请卡", template: "event-invite", canvas: "1:1" });
    // 发出去的消息还是完整的示例需求
    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    // ……并在文末记一行模板标记（气泡里显示成模板标签）
    expect(JSON.parse(String(sent?.[1]?.body)).text).toBe(`${picked.prompt}\n\n${formatTemplateBlock(picked)}`);
  });

  test("已有项目：只读显示它绑定的模板（没有取消按钮）", () => {
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        project: projectSnapshot({ project: projectSummary({ template: "event-invite", canvas: "1:1" }) }) as never,
        templates: [template()],
        loading: false,
      });
    });
    render(<Composer />);

    const chip = document.getElementById("templateChip");
    expect(chip).toHaveTextContent("活动邀请卡");
    expect(chip).toHaveTextContent("1:1");
    expect(screen.queryByRole("button", { name: "取消模板" })).toBeNull();
  });

  test("已有项目绑定的模板不在模板库里（模板被删了）：显示 id，不假装有标题", () => {
    act(() => {
      useStudioStore.setState({
        settings: settings() as never,
        project: projectSnapshot({ project: projectSummary({ template: "gone-template", canvas: "4:5" }) }) as never,
        templates: [],
        loading: false,
      });
    });
    render(<Composer />);

    expect(document.getElementById("templateChip")).toHaveTextContent("gone-template");
  });

  test("模型按钮显示可用模型，点开列出全部并写默认模型", async () => {
    const user = userEvent.setup();
    seedModels();
    const fetchMock = stubFetch(() => json(settings({ defaultModel: { provider: "openai", model: "gpt-5" } })));
    render(<Composer />);

    expect(screen.getByText("Claude")).toBeInTheDocument();
    await user.click(document.getElementById("modelBtn") as HTMLButtonElement);

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    await user.click(options[1] as HTMLElement);
    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ defaultModel: { provider: "openai", model: "gpt-5" } });
    expect(useStudioStore.getState().toast).toBe("默认模型：GPT-5");
  });

  test("模型菜单按 Esc 关掉", async () => {
    const user = userEvent.setup();
    render(<Composer />);

    await user.click(document.getElementById("modelBtn") as HTMLButtonElement);
    expect(screen.getAllByRole("option")).toHaveLength(2);

    await user.keyboard("{Escape}");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  test("没有可用模型：提示去配置模型", async () => {
    const user = userEvent.setup();
    seedModels({ models: [] });
    render(<Composer />);

    expect(screen.getByText("未配置模型")).toBeInTheDocument();
    await user.click(document.getElementById("modelBtn") as HTMLButtonElement);
    expect(screen.getByText("还没有可用的模型")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "去配置模型" }));
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(useUiStore.getState().settingsTab).toBe("models");
  });

  test("会话换了模型后按钮跟着变", () => {
    seedModels();
    useSessionStore.setState({ model: "gpt-5" });
    render(<Composer />);
    expect(screen.getByText("GPT-5")).toBeInTheDocument();
  });

  test("上传附件：落进项目 assets/，发送时把路径写进消息文本，发送后清空", async () => {
    const user = userEvent.setup();
    act(() => {
      useStudioStore.setState({ settings: settings() as never, project: null, loading: false });
    });
    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/studio/assets") {
        return json(
          { assets: [{ path: "assets/logo.png", name: "logo.png", bytes: 3, mime: "image/png", url: "/api/projects/p1/raw/assets/logo.png" }] },
          201,
        );
      }
      if (String(url) === "/api/projects/p1") return json(projectSnapshot());
      return json({ ok: true, running: true });
    });
    render(<Composer />);

    const input = screen.getByTestId("attach-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["abc"], "logo.png", { type: "image/png" })] } });

    expect(await screen.findByText("logo.png")).toBeInTheDocument();
    const upload = fetchMock.mock.calls.find(([url]) => String(url) === "/api/studio/assets");
    expect(upload?.[1]?.body).toBeInstanceOf(FormData);

    await user.type(textarea(), "用这张图做首屏");
    await user.click(sendButton());

    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    const body = JSON.parse(String(sent?.[1]?.body)) as { text: string };
    expect(body.text).toContain("用这张图做首屏");
    expect(body.text).toContain("assets/logo.png");
    // 发送后附件清空
    expect(screen.queryByText("logo.png")).not.toBeInTheDocument();
  });

  test("上传到会话所属的项目（不用设置里那个旧项目）", async () => {
    act(() => {
      // 设置里还指着上一个项目，会话已经在新项目里：必须传会话的
      useStudioStore.setState({ settings: settings({ projectId: "old-proj" }) as never, project: null, loading: false });
      useSessionStore.setState({ projectId: "s-proj" });
    });
    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/studio/assets") {
        return json({ assets: [{ path: "assets/logo.png", name: "logo.png", bytes: 3, mime: "image/png", url: "/api/projects/s-proj/raw/assets/logo.png" }] }, 201);
      }
      if (String(url) === "/api/projects/s-proj") return json(projectSnapshot());
      return json({ ok: true, running: true });
    });
    render(<Composer />);

    fireEvent.change(screen.getByTestId("attach-input"), {
      target: { files: [new File(["abc"], "logo.png", { type: "image/png" })] },
    });

    expect(await screen.findByText("logo.png")).toBeInTheDocument();
    const upload = fetchMock.mock.calls.find(([url]) => String(url) === "/api/studio/assets");
    expect((upload?.[1]?.body as FormData).get("projectId")).toBe("s-proj");
  });

  test("草稿态先选文件：项目建好后再上传到**新**项目，消息带路径", async () => {
    const user = userEvent.setup();
    act(() => {
      // 点了「新建项目」：设置里的 projectId 还是旧的，新项目要等第一条消息才落盘
      useStudioStore.setState({ settings: settings({ projectId: "old-proj" }) as never, drafting: true, project: null, projects: [], loading: false });
    });
    useSessionStore.setState({ sessionId: null, projectId: null, loading: false, bootError: null });
    const fetchMock = stubFetch((url, init) => {
      if (String(url) === "/api/projects" && init?.method === "POST") return json({ id: "p-new", dir: "/work/p-new", createdAt: 1 }, 201);
      if (String(url) === "/api/studio/assets") {
        return json({ assets: [{ path: "assets/logo.png", name: "logo.png", bytes: 3, mime: "image/png", url: "/api/projects/p-new/raw/assets/logo.png" }] }, 201);
      }
      if (String(url) === "/api/settings") return json(settings({ projectId: "p-new" }));
      if (String(url) === "/api/projects/p-new") return json(projectSnapshot());
      if (String(url) === "/api/projects") return json({ projects: [] });
      if (String(url) === "/api/sessions" && init?.method === "POST") {
        return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", workCwd: "/work", model: "m", provider: "p", revision: 0 });
      }
      if (String(url) === "/api/sessions/s-new") return json({ id: "s-new", projectId: "p-new", projectDir: "/work/p-new", revision: 0, running: false, messages: [], pendingChoices: [] });
      return json({ ok: true, running: true });
    });
    render(<Composer />);

    fireEvent.change(screen.getByTestId("attach-input"), {
      target: { files: [new File(["abc"], "logo.png", { type: "image/png" })] },
    });

    // 还没有项目：文件先留在本地，不上传
    expect(await screen.findByText("logo.png")).toBeInTheDocument();
    expect(screen.getByText("待上传")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/studio/assets")).toBe(false);

    await user.type(textarea(), "做一页猫粮落地页");
    await user.click(sendButton());

    await vi.waitFor(() => expect(useStudioStore.getState().drafting).toBe(false));
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    // 先建项目，再上传到新项目
    expect(urls.indexOf("/api/projects")).toBeLessThan(urls.indexOf("/api/studio/assets"));
    const upload = fetchMock.mock.calls.find(([url]) => String(url) === "/api/studio/assets");
    expect((upload?.[1]?.body as FormData).get("projectId")).toBe("p-new");

    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"));
    const body = JSON.parse(String(sent?.[1]?.body)) as { text: string };
    expect(body.text).toContain("做一页猫粮落地页");
    expect(body.text).toContain("assets/logo.png");
  });
});
