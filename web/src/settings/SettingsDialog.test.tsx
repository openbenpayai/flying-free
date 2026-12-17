/**
 * 设置面板（`SettingsDialog.tsx`）：四个分区、主题、发送按键、工具开关、
 * 模型（用户自配 LLM 端点，就地管理）、密钥只回末四位、子代理说明与开关。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { THEMES } from "../data/themes.ts";
import { bootstrapBody, endpoint, json, stubFetch } from "../test/helpers.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore } from "../store/uiStore.ts";

const open = (): void => {
  act(() => {
    useUiStore.getState().openSettings();
  });
};

const renderDialog = () => {
  const onPickTheme = vi.fn();
  render(<SettingsDialog theme="light" onPickTheme={onPickTheme} />);
  return { onPickTheme };
};

const settingsTab = (id: string): HTMLElement => document.querySelector(`[data-settings-tab="${id}"]`) as HTMLElement;
const page = (): HTMLElement => document.querySelector("[data-settings-page]") as HTMLElement;

const seedStudio = (patch: Record<string, unknown> = {}): void => {
  const body = bootstrapBody(patch);
  act(() => {
    useStudioStore.setState({
      settings: body.settings as never,
      endpoints: [endpoint()] as never,
      models: body.models as never,
      appKeys: body.appKeys as never,
      tools: body.tools as never,
      loading: false,
    });
  });
};

describe("SettingsDialog", () => {
  beforeEach(() => {
    stubFetch((url) => {
      if (String(url) === "/api/models") return json({ models: [] });
      if (String(url) === "/api/endpoints") return json({ endpoints: [] });
      return json({});
    });
  });

  test("默认关闭（没有 is-open），打开后渲染常规页", () => {
    renderDialog();
    expect(document.getElementById("settings")).not.toHaveClass("is-open");

    open();
    expect(document.getElementById("settings")).toHaveClass("is-open");
    expect(page()).toHaveAttribute("data-settings-page", "general");
  });

  test("Esc 关闭", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    await user.keyboard("{Escape}");
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  test("点背景关闭", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    await user.click(document.querySelector('#settings .sheet-backdrop') as HTMLElement);
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  test("分区切换：四个分区各自渲染", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    for (const id of ["models", "agents", "keys", "general"]) {
      await user.click(settingsTab(id));
      expect(page()).toHaveAttribute("data-settings-page", id);
      expect(useUiStore.getState().settingsTab).toBe(id);
    }
  });

  test("主题：14 套，当前项 aria-checked，点选回调", async () => {
    const user = userEvent.setup();
    const { onPickTheme } = renderDialog();
    open();

    const tiles = screen.getAllByRole("radio");
    expect(tiles).toHaveLength(THEMES.length);
    expect(document.querySelector('[data-theme-pick="light"]')).toHaveAttribute("aria-checked", "true");

    await user.click(document.querySelector('[data-theme-pick="pine"]') as HTMLElement);
    expect(onPickTheme).toHaveBeenCalledWith("pine");
  });

  test("发送按键：切到 Ctrl/Cmd + Enter 并提示", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    await user.click(document.querySelector('[data-enter-send="ctrl"]') as HTMLElement);
    expect(useUiStore.getState().enterSend).toBe("ctrl");
    expect(useUiStore.getState().toast).toBe("发送按键：Ctrl/Cmd + Enter");
  });

  test("开关：role=switch，点击翻转并提示", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    const toggle = screen.getByRole("switch", { name: "默认展开思考块" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);
    expect(useUiStore.getState().expandThinking).toBe(true);
    expect(screen.getByRole("switch", { name: "默认展开思考块" })).toHaveAttribute("aria-checked", "true");
    expect(useUiStore.getState().toast).toBe("默认展开思考块：已开启");
  });

  test("内置工具 chip：读服务端工具目录，点击写设置", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();

    const chip = screen.getByRole("button", { name: "write_file" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "write_file" })).toHaveAttribute("title", "写文件");

    const fetchMock = stubFetch(() => json({ ...bootstrapBody().settings, disabledTools: ["write_file"] }));
    await user.click(chip);
    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ disabledTools: ["write_file"] });
  });

  test("最大回合数：读设置里的值，改数字点保存写 PATCH 并提示", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();

    const input = document.querySelector("[data-max-turns-input]") as HTMLInputElement;
    expect(input).toHaveValue(60);

    const fetchMock = stubFetch((url) =>
      String(url) === "/api/settings" ? json({ ...bootstrapBody().settings, maxTurns: 30 }) : json({}),
    );
    await user.clear(input);
    await user.type(input, "30");
    await user.click(document.getElementById("maxTurnsSave") as HTMLElement);

    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ maxTurns: 30 });
    await waitFor(() => expect(useStudioStore.getState().toast).toBe("最大回合数：30 轮"));
    expect(useStudioStore.getState().settings?.maxTurns).toBe(30);
  });

  test("最大回合数：超出 1–500 不保存并提示范围", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();

    const fetchMock = stubFetch(() => json({}));
    const input = document.querySelector("[data-max-turns-input]") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "0");
    await user.click(document.getElementById("maxTurnsSave") as HTMLElement);

    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/settings")).toBe(false);
    expect(useStudioStore.getState().toast).toBe("最大回合数需为 1–500 的整数");
  });

  test("模型页：列出用户自配的端点，没有内置厂商，也**没有**能力 / 费用字段", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    expect(screen.getByText("DeepSeek")).toBeInTheDocument();
    expect(
      screen.getByText(/OpenAI Chat Completions · 1 个模型 · https:\/\/api\.deepseek\.com\/v1/),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-endpoint="deepseek"] .endpoint-models')).toHaveTextContent("deepseek-chat");
    expect(screen.getByText("已保存（abcd）")).toBeInTheDocument();

    const text = page().textContent ?? "";
    expect(text).not.toMatch(/Bedrock|Ant Ling|Cerebras/);
    expect(text).not.toMatch(/能力/);
    expect(text).not.toMatch(/费用/);
    expect(text).not.toMatch(/每百万 token/);
    expect(document.querySelector(".cost-table")).toBeNull();
    expect(document.querySelector(".cap-row")).toBeNull();
  });

  test("模型页：点「管理」就地展开编辑，不跳到密钥分区", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    await user.click(document.querySelector('[data-endpoint-manage="deepseek"]') as HTMLElement);
    // 仍停在模型页
    expect(page()).toHaveAttribute("data-settings-page", "models");
    expect(useUiStore.getState().settingsTab).toBe("models");

    const url = document.getElementById("endpoint-deepseek-url") as HTMLInputElement;
    expect(url.value).toBe("https://api.deepseek.com/v1");
    const protocol = document.getElementById("endpoint-deepseek-protocol") as HTMLSelectElement;
    expect(protocol.value).toBe("openai-completions");
    const key = document.getElementById("endpoint-deepseek-key") as HTMLInputElement;
    expect(key).toHaveAttribute("type", "password");
    expect(key.placeholder).toContain("已保存（abcd）");
    expect(document.querySelector('[data-selected-model="deepseek-chat"]')).not.toBeNull();

    const fetchMock = stubFetch((requestUrl) => {
      if (String(requestUrl) === "/api/models") return json({ models: [] });
      if (String(requestUrl) === "/api/endpoints") return json({ endpoints: [endpoint()] });
      return json({ endpoint: endpoint({ models: [{ id: "deepseek-reasoner" }] }) });
    });
    await user.clear(url);
    await user.type(url, "https://api.deepseek.com/v2");
    await user.click(document.querySelector("[data-endpoint-save]") as HTMLElement);

    const call = fetchMock.mock.calls.find(([requestUrl, init]) => String(requestUrl) === "/api/endpoints/deepseek" && init?.method === "PUT");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      protocol: "openai-completions",
      baseUrl: "https://api.deepseek.com/v2",
      models: [{ id: "deepseek-chat" }],
      name: "DeepSeek",
    });
    await waitFor(() => expect(useStudioStore.getState().toast).toBe("端点已保存"));
    // 保存后收起，页面不回显密钥
    expect(page().textContent).not.toContain("sk-secret-1234");
  });

  test("模型页：管理里勾「清除密钥」→ PUT 带空串 apiKey", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));
    await user.click(document.querySelector('[data-endpoint-manage="deepseek"]') as HTMLElement);

    const fetchMock = stubFetch((requestUrl) => {
      if (String(requestUrl) === "/api/models") return json({ models: [] });
      if (String(requestUrl) === "/api/endpoints") return json({ endpoints: [endpoint({ key: { set: false } })] });
      return json({ endpoint: endpoint({ key: { set: false } }) });
    });
    await user.click(screen.getByRole("checkbox"));
    await user.click(document.querySelector("[data-endpoint-save]") as HTMLElement);

    const call = fetchMock.mock.calls.find(([requestUrl, init]) => String(requestUrl) === "/api/endpoints/deepseek" && init?.method === "PUT");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      protocol: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      models: [{ id: "deepseek-chat" }],
      name: "DeepSeek",
      apiKey: "",
    });
  });

  test("模型页：添加端点走 POST，探测后多选模型，密钥只发不收；删除走 DELETE", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const fetchMock = stubFetch((requestUrl) => {
      if (String(requestUrl) === "/api/models") return json({ models: [] });
      if (String(requestUrl) === "/api/endpoints") return json({ endpoints: [endpoint()] });
      if (String(requestUrl) === "/api/endpoints/probe") {
        return json({
          models: [
            { id: "m1", name: "模型一", contextWindow: 128_000, reasoning: true },
            { id: "m2" },
          ],
        });
      }
      return json({ endpoint: endpoint({ id: "custom" }) });
    });

    await user.click(document.getElementById("endpointAdd") as HTMLElement);
    await user.type(document.getElementById("endpoint-new-name") as HTMLInputElement, "我的端点");
    await user.type(document.getElementById("endpoint-new-url") as HTMLInputElement, "https://llm.example/v1");
    await user.type(document.getElementById("endpoint-new-key") as HTMLInputElement, "sk-secret-1234");
    // 还没选模型：保存按钮禁用
    expect(document.querySelector("[data-endpoint-save]")).toBeDisabled();

    await user.click(document.querySelector("[data-endpoint-probe]") as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-probe-model="m1"]')).not.toBeNull());
    const probeCall = fetchMock.mock.calls.find(([requestUrl]) => String(requestUrl) === "/api/endpoints/probe");
    expect(JSON.parse(String(probeCall?.[1]?.body))).toEqual({
      baseUrl: "https://llm.example/v1",
      protocol: "openai-completions",
      apiKey: "sk-secret-1234",
    });

    await user.click(document.querySelector('[data-probe-model="m1"]') as HTMLElement);
    await user.click(document.querySelector('[data-probe-model="m2"]') as HTMLElement);
    expect(document.querySelectorAll("[data-selected-model]")).toHaveLength(2);
    await user.click(document.querySelector("[data-endpoint-save]") as HTMLElement);

    const created = fetchMock.mock.calls.find(([requestUrl, init]) => String(requestUrl) === "/api/endpoints" && init?.method === "POST");
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({
      protocol: "openai-completions",
      baseUrl: "https://llm.example/v1",
      models: [{ id: "m1", name: "模型一" }, { id: "m2" }],
      name: "我的端点",
      apiKey: "sk-secret-1234",
    });
    await waitFor(() => expect(useStudioStore.getState().toast).toBe("端点已添加"));

    await user.click(document.querySelector('[data-endpoint-remove="deepseek"]') as HTMLElement);
    const removed = fetchMock.mock.calls.find(([requestUrl, init]) => String(requestUrl) === "/api/endpoints/deepseek" && init?.method === "DELETE");
    expect(removed).toBeDefined();
  });

  test("模型页：探测不可用时仍可手动填模型 id；协议随保存提交", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const fetchMock = stubFetch((requestUrl) => {
      if (String(requestUrl) === "/api/models") return json({ models: [] });
      if (String(requestUrl) === "/api/endpoints") return json({ endpoints: [endpoint()] });
      return json({ endpoint: endpoint({ id: "custom" }) });
    });

    await user.click(document.getElementById("endpointAdd") as HTMLElement);
    await user.selectOptions(document.getElementById("endpoint-new-protocol") as HTMLSelectElement, "anthropic-messages");
    await user.type(document.getElementById("endpoint-new-url") as HTMLInputElement, "https://api.anthropic.com");
    await user.type(document.getElementById("endpoint-new-manual-model") as HTMLInputElement, "claude-sonnet-4-5");
    await user.click(document.querySelector("[data-endpoint-add-model]") as HTMLElement);
    expect(document.querySelector('[data-selected-model="claude-sonnet-4-5"]')).not.toBeNull();
    await user.click(document.querySelector("[data-endpoint-save]") as HTMLElement);

    const created = fetchMock.mock.calls.find(([requestUrl, init]) => String(requestUrl) === "/api/endpoints" && init?.method === "POST");
    expect(JSON.parse(String(created?.[1]?.body))).toEqual({
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      models: [{ id: "claude-sonnet-4-5" }],
    });
  });

  test("模型页：编辑已有端点探测时沿用已存密钥（只发 endpointId，不回传密钥）", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));
    await user.click(document.querySelector('[data-endpoint-manage="deepseek"]') as HTMLElement);

    const fetchMock = stubFetch((requestUrl) => {
      if (String(requestUrl) === "/api/models") return json({ models: [] });
      if (String(requestUrl) === "/api/endpoints") return json({ endpoints: [endpoint()] });
      if (String(requestUrl) === "/api/endpoints/probe") {
        return json({ models: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] });
      }
      return json({});
    });

    await user.click(document.querySelector("[data-endpoint-probe]") as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-probe-model="deepseek-reasoner"]')).not.toBeNull());
    const probeCall = fetchMock.mock.calls.find(([requestUrl]) => String(requestUrl) === "/api/endpoints/probe");
    expect(JSON.parse(String(probeCall?.[1]?.body))).toEqual({
      baseUrl: "https://api.deepseek.com/v1",
      protocol: "openai-completions",
      endpointId: "deepseek",
    });
    // 已选的模型在候选列表里默认勾上，未选的不勾
    expect((document.querySelector('[data-probe-model="deepseek-chat"] input') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('[data-probe-model="deepseek-reasoner"] input') as HTMLInputElement).checked).toBe(false);
  });

  test("模型页：默认模型按端点分组，同名模型按 provider + model 区分", async () => {
    const user = userEvent.setup();
    const model = (provider: string, providerName: string, id: string, name = id) => ({
      provider,
      providerName,
      id,
      name,
      baseUrl: "https://llm.example/v1",
      contextWindow: 128_000,
      maxTokens: 8192,
    });
    seedStudio({
      settings: {
        ...bootstrapBody().settings,
        defaultModel: { provider: "deepseek", model: "deepseek-chat" },
      },
      models: [
        model("deepseek", "DeepSeek", "deepseek-chat"),
        model("deepseek", "DeepSeek", "deepseek-reasoner"),
        model("gateway", "网关", "deepseek-chat", "网关版 DeepSeek"),
      ],
    });
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const select = document.getElementById("defaultModelSelect") as HTMLSelectElement;
    const groups = select.querySelectorAll("optgroup");
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute("label", "DeepSeek");
    expect(groups[1]).toHaveAttribute("label", "网关");
    expect(select.value).toBe("deepseek\u0000deepseek-chat");

    const fetchMock = stubFetch(() =>
      json({
        ...bootstrapBody().settings,
        defaultModel: { provider: "gateway", model: "deepseek-chat" },
      }),
    );
    const target = groups[1]?.querySelectorAll("option")[0] as HTMLOptionElement;
    await user.selectOptions(select, target);
    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ defaultModel: { provider: "gateway", model: "deepseek-chat" } });
  });

  test("模型页：没有端点时提示去添加", async () => {
    const user = userEvent.setup();
    seedStudio();
    act(() => {
      useStudioStore.setState({ endpoints: [] });
    });
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    expect(document.querySelector("[data-endpoint-empty]")).toHaveTextContent("还没有端点");
  });

  test("子代理：说明 + 开关写进停用列表", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(() => json({ workCwd: null, projectId: null, defaultModel: null, disabledTools: ["spawn_subagents"], endpoints: [] }));
    renderDialog();
    open();

    await user.click(settingsTab("agents"));
    expect(document.getElementById("agentsNote")).toHaveTextContent("spawn_subagents");
    expect(document.getElementById("agentsFacts")).toHaveTextContent("同时最多跑 3 个");
    const toggle = document.getElementById("agentsToggle") as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    await user.click(toggle);
    const call = fetchMock.mock.calls.find(([url]) => String(url) === "/api/settings");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ disabledTools: ["spawn_subagents"] });

  });


  test("密钥页：只有 TTS / 联网搜索，没有模型厂商密钥", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    expect(screen.getByText("TTS（视频朗读）")).toBeInTheDocument();
    expect(screen.getByText("联网搜索")).toBeInTheDocument();
    expect(document.getElementById("providerKeysGrid")).toBeNull();
    expect(page().textContent).toMatch(/LLM 的密钥跟着端点走/);
  });

  test("密钥页：TTS / 联网搜索保存与清除", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const card = (document.querySelector('[data-key-secret="search"]') as HTMLElement).closest(".key-card") as HTMLElement;
    expect(card).toHaveTextContent("未保存");

    const fetchMock = stubFetch(() =>
      json({ ttsKey: { set: false }, ttsUrl: "", webSearchKey: { set: true, hint: "abcd" }, webSearchUrl: "https://api.tavily.com/search" }),
    );
    await user.type(document.querySelector('[data-key-url-input="search"]') as HTMLInputElement, "https://api.tavily.com/search");
    await user.type(document.querySelector('[data-key-secret="search"]') as HTMLInputElement, "sk-test-abcd");
    const save = [...card.querySelectorAll("button")].find((node) => node.textContent?.trim() === "保存") as HTMLElement;
    await user.click(save);

    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings/keys" && init?.method === "PUT");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      webSearchUrl: "https://api.tavily.com/search",
      webSearchKey: "sk-test-abcd",
    });
    await waitFor(() => expect(card).toHaveTextContent("已保存（abcd）"));
    expect(card).not.toHaveTextContent("sk-test");
    expect((document.querySelector('[data-key-secret="search"]') as HTMLInputElement).value).toBe("");
  });

  test("密钥页：点服务商把地址填进输入框", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const url = document.querySelector('[data-key-url-input="search"]') as HTMLInputElement;
    await waitFor(() => expect(url.value).toBe(""));
    await user.click(screen.getByRole("button", { name: /Tavily/ }));
    expect(url.value).toBe("https://api.tavily.com/search");
    expect(useStudioStore.getState().toast).toBe("已填入地址");
  });
});
