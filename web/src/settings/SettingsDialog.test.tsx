/**
 * 设置面板（`SettingsDialog.tsx`）：五个分区、主题、发送按键、工具开关、模型（无能力 / 费用）、
 * 密钥只回末四位、子代理 / 插件标注未接入。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { THEMES } from "../data/themes.ts";
import { bootstrapBody, json, stubFetch } from "../test/helpers.ts";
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
      providers: body.providers as never,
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
      if (String(url).includes("/key")) return json({ provider: "anthropic", set: true, hint: "abcd" });
      if (String(url) === "/api/models") return json({ models: [] });
      if (String(url) === "/api/providers") return json({ providers: [] });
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

  test("分区切换：五个分区各自渲染", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    for (const id of ["models", "agents", "plugins", "keys", "general"]) {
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

  test("模型页：列厂商与凭据状态，**没有**能力 / 费用字段", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    expect(screen.getByText("Anthropic")).toBeInTheDocument();
    expect(screen.getByText(/18 个模型/)).toBeInTheDocument();
    expect(screen.getByText("已配置（stored credential）")).toBeInTheDocument();

    const text = page().textContent ?? "";
    expect(text).not.toMatch(/能力/);
    expect(text).not.toMatch(/费用/);
    expect(text).not.toMatch(/每百万 token/);
    expect(document.querySelector(".cost-table")).toBeNull();
    expect(document.querySelector(".cap-row")).toBeNull();
  });

  test("模型页：自定义端点保存走 PATCH，密钥只发不收", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const fetchMock = stubFetch((url) => {
      if (String(url) === "/api/models") return json({ models: [] });
      if (String(url) === "/api/providers") return json({ providers: [] });
      return json({ ...bootstrapBody().settings, customEndpoint: { baseUrl: "https://llm.example/v1", modelId: "m", contextWindow: 128000, maxTokens: 8192, reasoning: false } });
    });

    await user.type(document.getElementById("customBaseUrl") as HTMLInputElement, "https://llm.example/v1");
    await user.type(document.getElementById("customModelId") as HTMLInputElement, "m");
    await user.type(document.getElementById("customApiKey") as HTMLInputElement, "sk-secret-1234");
    await user.click(document.getElementById("customSave") as HTMLElement);

    const call = fetchMock.mock.calls.find(([url, init]) => String(url) === "/api/settings" && init?.method === "PATCH");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      customEndpoint: { baseUrl: "https://llm.example/v1", modelId: "m", apiKey: "sk-secret-1234" },
    });
    await waitFor(() => expect(useStudioStore.getState().toast).toBe("自定义端点已保存"));
    // 保存后密钥框清空，页面不回显密钥
    expect((document.getElementById("customApiKey") as HTMLInputElement).value).toBe("");
    expect(page().textContent).not.toContain("sk-secret-1234");
  });

  test("子代理 / 插件：保留分区并明确标注未接入", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    await user.click(settingsTab("agents"));
    expect(document.getElementById("agentsNote")).toHaveTextContent("未接入");
    expect(screen.getByText("未接入")).toBeInTheDocument();

    await user.click(settingsTab("plugins"));
    expect(document.getElementById("pluginsNote")).toHaveTextContent("未接入");
  });

  test("密钥页：厂商密钥只显示末四位，保存后清空输入框", async () => {
    const user = userEvent.setup();
    seedStudio();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const secret = document.querySelector('[data-key-secret="anthropic"]') as HTMLInputElement;
    expect(secret).toHaveAttribute("type", "password");
    const card = secret.closest(".key-card") as HTMLElement;
    await waitFor(() => expect(card).toHaveTextContent("已保存（abcd）"));

    const fetchMock = stubFetch((url) => {
      if (String(url).endsWith("/key")) return json({ provider: "anthropic", set: true, hint: "wxyz" });
      // 保存后 store 会重拉模型与厂商列表；厂商不能消失，否则卡片被卸载
      if (String(url) === "/api/providers") return json({ providers: bootstrapBody().providers });
      return json({ models: [] });
    });
    await user.type(secret, "sk-new-wxyz");
    const save = [...card.querySelectorAll("button")].find((node) => node.textContent?.trim() === "保存") as HTMLElement;
    await user.click(save);

    const call = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/key") && init?.method === "PUT");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ key: "sk-new-wxyz" });
    await waitFor(() => expect(useStudioStore.getState().toast).toBe("密钥已保存"));
    await waitFor(() => expect(card).toHaveTextContent("已保存（wxyz）"));
    expect(card).not.toHaveTextContent("sk-new");
    expect(secret.value).toBe("");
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
