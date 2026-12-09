/**
 * 设置面板（`SettingsDialog.tsx`）：开关 / 分区切换 / Esc / 主题 / 发送按键 / 密钥掩码。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { demoThemes } from "../data/demo.ts";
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

describe("SettingsDialog", () => {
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
    expect(tiles).toHaveLength(demoThemes.length);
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

  test("内置工具 chip：aria-pressed 翻转", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();

    const chip = screen.getByRole("button", { name: "ask_user" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    await user.click(chip);
    expect(screen.getByRole("button", { name: "ask_user" })).toHaveAttribute("aria-pressed", "true");
  });

  test("模型页：添加 → 列表多一项并选中；保存后显示「已保存」", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const before = document.querySelectorAll("#modelList .config-item").length;
    await user.click(document.getElementById("modelAddBtn") as HTMLElement);
    expect(document.querySelectorAll("#modelList .config-item")).toHaveLength(before + 1);

    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("✓ 已保存")).toBeInTheDocument();
    expect(useUiStore.getState().toast).toBe("已保存 新模型");
  });

  test("模型页：删除当前项后选中第一项", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();
    await user.click(settingsTab("models"));

    const before = document.querySelectorAll("#modelList .config-item").length;
    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(document.querySelectorAll("#modelList .config-item")).toHaveLength(before - 1);
    expect(useUiStore.getState().toast).toBe("已删除");
  });

  test("密钥页：密码框掩码，保存后只留末四位，输入框清空", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const secret = document.querySelector('[data-key-secret="search"]') as HTMLInputElement;
    expect(secret).toHaveAttribute("type", "password");

    const card = secret.closest(".key-card") as HTMLElement;
    expect(card).toHaveTextContent("未保存");

    // 纯本地演示状态，不发请求；用假 key，只验证「只回显末四位」
    await user.type(secret, "sk-test-abcd");
    const save = [...card.querySelectorAll("button")].find((node) => node.textContent?.trim() === "保存") as HTMLElement;
    await user.click(save);

    expect(card).toHaveTextContent("已保存（abcd）");
    expect(card).not.toHaveTextContent("sk-test");
    expect(secret.value).toBe("");
    expect(useUiStore.getState().toast).toBe("密钥已保存");
  });

  test("密钥页：清除后回到「未保存」", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const card = (document.querySelector('[data-key-secret="tts"]') as HTMLElement).closest(".key-card") as HTMLElement;
    expect(card).toHaveTextContent("已保存（3f9a）");

    const clear = [...card.querySelectorAll("button")].find((node) => node.textContent?.trim() === "清除") as HTMLElement;
    await user.click(clear);
    expect(card).toHaveTextContent("未保存");
    expect(useUiStore.getState().toast).toBe("密钥已清除");
  });

  test("密钥页：点服务商把地址填进输入框", async () => {
    const user = userEvent.setup();
    renderDialog();
    open();
    await user.click(settingsTab("keys"));

    const url = document.querySelector('[data-key-url-input="search"]') as HTMLInputElement;
    expect(url.value).toBe("");
    await user.click(screen.getByRole("button", { name: /Tavily/ }));
    expect(url.value).toBe("https://api.tavily.com/search");
    expect(useUiStore.getState().toast).toBe("已填入地址");
  });
});
