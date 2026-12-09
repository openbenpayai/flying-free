/**
 * 设置面板（原型 `div#settings`）：常规 / 模型 / 子代理 / 插件 / 密钥 五个分区。
 *
 * 全部是原型演示数据——后端还没有 settings / keys 接口（front-design-v0 §4.8）。
 * 主题切换是**真的**（写 localStorage + data-theme）。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import {
  IconBot,
  IconCheck,
  IconChip,
  IconClose,
  IconKey,
  IconPlug,
  IconSliders,
} from "../common/icons.tsx";
import {
  demoAgents,
  demoBuiltinTools,
  demoKeys,
  demoModels,
  demoPlugins,
  demoThemes,
  type DemoAgent,
  type DemoModel,
  type DemoPlugin,
} from "../data/demo.ts";
import { useUiStore, type SettingsTab } from "../store/uiStore.ts";

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: JSX.Element }[] = [
  { id: "general", label: "常规", icon: <IconSliders size={15} /> },
  { id: "models", label: "模型", icon: <IconChip size={15} /> },
  { id: "agents", label: "子代理", icon: <IconBot size={15} /> },
  { id: "plugins", label: "插件", icon: <IconPlug size={15} /> },
  { id: "keys", label: "密钥", icon: <IconKey size={15} /> },
];

const Switch = ({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }): JSX.Element => (
  <button className={`switch${on ? " is-on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={onToggle}>
    <i />
  </button>
);

/* ───────── 常规 ───────── */

const GeneralPage = ({ theme, onPickTheme }: { theme: string; onPickTheme: (id: string) => void }): JSX.Element => {
  const enterSend = useUiStore((state) => state.enterSend);
  const setEnterSend = useUiStore((state) => state.setEnterSend);
  const expandThinking = useUiStore((state) => state.expandThinking);
  const cacheMissHint = useUiStore((state) => state.cacheMissHint);
  const powerShell = useUiStore((state) => state.powerShell);
  const toggleSwitch = useUiStore((state) => state.toggleSwitch);
  const locale = useUiStore((state) => state.locale);
  const setLocale = useUiStore((state) => state.setLocale);
  const pushRegistered = useUiStore((state) => state.pushRegistered);
  const registerPush = useUiStore((state) => state.registerPush);
  const showToast = useUiStore((state) => state.showToast);
  const [tools, setTools] = useState(demoBuiltinTools);

  return (
    <div className="settings-page" data-settings-page="general">
      <section className="settings-group">
        <h3>外观</h3>
        <p className="settings-note">主题会立刻应用到整个创作台。</p>
        <div className="theme-grid" id="themeGrid" role="radiogroup" aria-label="外观">
          {demoThemes.map((item) => (
            <button
              key={item.id}
              className={`theme-tile${theme === item.id ? " is-active" : ""}`}
              role="radio"
              aria-checked={theme === item.id}
              data-theme-pick={item.id}
              onClick={() => onPickTheme(item.id)}
            >
              {item.id === "auto" ? (
                <span className="theme-swatch" style={{ background: "var(--bg-panel)" }}>
                  <span className="bar" style={{ background: "#ffffff", border: "1px solid rgba(128,128,128,.3)" }} />
                  <span className="bar" style={{ background: "#1a1a1a" }} />
                </span>
              ) : (
                <span className="theme-swatch" data-theme={item.id} style={{ background: "var(--bg-panel)" }}>
                  <span className="bar" style={{ background: "var(--bg)", border: "1px solid var(--border)" }} />
                  <span className="chip" style={{ background: "var(--accent)" }} />
                </span>
              )}
              <span className="theme-name">
                {item.name}
                <IconCheck size={13} className="check" />
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h3>创作台</h3>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>发送按键</b>
              <span>输入提示词时用哪个组合键发送</span>
            </div>
            <div className="seg" id="enterSendSeg">
              <button
                data-enter-send="enter"
                className={enterSend === "enter" ? "is-active" : undefined}
                onClick={() => {
                  setEnterSend("enter");
                  showToast("发送按键：Enter");
                }}
              >
                Enter
              </button>
              <button
                data-enter-send="ctrl"
                className={enterSend === "ctrl" ? "is-active" : undefined}
                onClick={() => {
                  setEnterSend("ctrl");
                  showToast("发送按键：Ctrl/Cmd + Enter");
                }}
              >
                Ctrl/Cmd + Enter
              </button>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <b>默认展开思考块</b>
              <span>新会话里模型的思考过程默认展开</span>
            </div>
            <Switch on={expandThinking} onToggle={() => toggleSwitch("expandThinking")} label="默认展开思考块" />
          </div>
          <div className="settings-row">
            <div>
              <b>缓存未命中提示</b>
              <span>会话因缓存失效变慢时给出提示</span>
            </div>
            <Switch on={cacheMissHint} onToggle={() => toggleSwitch("cacheMissHint")} label="缓存未命中提示" />
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h3>内置工具</h3>
        <p className="settings-note">工具菜单选 configured 时，新会话启用这些工具。保存到全局 defaultTools。</p>
        <div className="tool-chips" id="toolChips">
          {tools.map((tool, index) => (
            <button
              key={tool.name}
              className={`tool-chip${tool.on ? " is-on" : ""}`}
              aria-pressed={tool.on}
              onClick={() => {
                const next = tools.map((candidate, i) => (i === index ? { ...candidate, on: !candidate.on } : candidate));
                setTools(next);
                showToast(`${tool.name}：${!tool.on ? "已启用" : "已停用"}`);
              }}
            >
              {tool.name}
            </button>
          ))}
        </div>
      </section>

      <section className="settings-group">
        <h3>Shell 工具</h3>
        <p className="settings-note">选择模型执行命令时使用的 Shell。直接输入的 ! 和 !! 命令仍使用 Bash。</p>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>使用 PowerShell 替代 Bash</b>
              <span>仅在 Windows 上生效</span>
            </div>
            <Switch on={powerShell} onToggle={() => toggleSwitch("powerShell")} label="PowerShell" />
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h3>后台推送</h3>
        <p className="settings-note">会话在后台完成时发送通知。iPhone 需先将本站添加到主屏幕（iOS 16.4+）。</p>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>推送通知</b>
              <span id="pushStatus" style={pushRegistered ? { color: "var(--success)" } : undefined}>
                {pushRegistered ? "✅ 推送已注册，后台通知就绪。" : "尚未注册"}
              </span>
            </div>
            <button className="btn" id="pushBtn" onClick={registerPush}>
              注册推送
            </button>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h3>语言</h3>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>界面语言</b>
            </div>
            <div className="seg" id="localeSeg">
              {(
                [
                  ["zh-CN", "简体中文"],
                  ["zh-TW", "繁體中文"],
                  ["en", "English"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  data-locale={id}
                  className={locale === id ? "is-active" : undefined}
                  onClick={() => {
                    setLocale(id);
                    showToast(`原型演示：界面语言 ${label}`);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

/* ───────── 模型 / 子代理 / 插件：左侧列表 + 右侧详情 ───────── */

type ConfigKind = "models" | "agents" | "plugins";
type ConfigItem = DemoModel | DemoAgent | DemoPlugin;

const isModel = (item: ConfigItem): item is DemoModel => "provider" in item;
const isAgent = (item: ConfigItem): item is DemoAgent => "prompt" in item;

const ConfigPage = ({ kind }: { kind: ConfigKind }): JSX.Element => {
  const showToast = useUiStore((state) => state.showToast);
  const [list, setList] = useState<ConfigItem[]>(() =>
    kind === "models" ? [...demoModels] : kind === "agents" ? [...demoAgents] : [...demoPlugins],
  );
  const [activeId, setActiveId] = useState<string>(() => list[0]?.id ?? "");
  const [saved, setSaved] = useState(false);

  const item = list.find((candidate) => candidate.id === activeId);

  const patch = (id: string, changes: Partial<ConfigItem>): void => {
    setList((current) => current.map((candidate) => (candidate.id === id ? ({ ...candidate, ...changes } as ConfigItem) : candidate)));
    setSaved(false);
  };

  const subtitle = (candidate: ConfigItem): string =>
    isModel(candidate) ? candidate.provider : isAgent(candidate) ? candidate.model : `v${(candidate as DemoPlugin).version}`;

  const add = (): void => {
    const id = `${kind}-${Date.now()}`;
    const fresh: ConfigItem =
      kind === "models"
        ? {
            id,
            name: "新模型",
            provider: "custom",
            enabled: false,
            contextWindow: 128000,
            baseUrl: "https://",
            capabilities: ["工具调用"],
            cost: { input: "0.00", output: "0.00", cacheRead: "0.00", cacheWrite: "0.00" },
            thinking: "off",
          }
        : kind === "agents"
          ? { id, name: "新子代理", desc: "描述这个子代理做什么", enabled: false, model: demoModels[0]?.name ?? "", prompt: "你是……" }
          : { id, name: "新插件", desc: "描述这个插件做什么", enabled: false, version: "0.1.0", source: "本地", config: "{\n}" };
    setList((current) => [...current, fresh]);
    setActiveId(id);
    showToast("已添加，填好后点保存");
  };

  const remove = (id: string): void => {
    const next = list.filter((candidate) => candidate.id !== id);
    setList(next);
    setActiveId(next[0]?.id ?? "");
    showToast("已删除");
  };

  const listId = kind === "models" ? "modelList" : kind === "agents" ? "agentList" : "pluginList";
  const detailId = kind === "models" ? "modelDetail" : kind === "agents" ? "agentDetail" : "pluginDetail";
  const addId = kind === "models" ? "modelAddBtn" : kind === "agents" ? "agentAddBtn" : "pluginAddBtn";

  return (
    <div className="settings-page" data-settings-page={kind}>
      <div className="config-split">
        <aside className="config-side">
          <div className="config-side-head">
            <span>{kind === "models" ? "已配置" : kind === "agents" ? "子代理" : "插件"}</span>
            <button className="btn btn-sm btn-soft" id={addId} onClick={add}>
              添加
            </button>
          </div>
          <div className="config-list" id={listId}>
            {list.map((candidate) => (
              <button
                key={candidate.id}
                className={`config-item${candidate.id === activeId ? " is-active" : ""}${candidate.enabled ? " is-on" : ""}`}
                data-config={kind}
                data-id={candidate.id}
                onClick={() => {
                  setActiveId(candidate.id);
                  setSaved(false);
                }}
              >
                <b>
                  <i className="dot" />
                  {candidate.name}
                </b>
                <span>{subtitle(candidate)}</span>
              </button>
            ))}
          </div>
        </aside>

        <div className="config-detail" id={detailId}>
          {item ? (
            <>
              <div className="detail-head">
                <b>{item.name}</b>
                {isModel(item) ? <span className="tag">{item.provider}</span> : null}
                {!isModel(item) && !isAgent(item) ? <span className="tag">{(item as DemoPlugin).source}</span> : null}
                <span className="spacer" />
                <Switch
                  on={item.enabled}
                  onToggle={() => {
                    patch(item.id, { enabled: !item.enabled });
                    showToast(`${item.name}：${!item.enabled ? "已启用" : "已停用"}`);
                  }}
                  label={item.name}
                />
              </div>

              <div className="field-grid">
                <div className="field">
                  <label>名称</label>
                  <input value={item.name} onChange={(event) => patch(item.id, { name: event.target.value })} />
                </div>

                {isModel(item) ? (
                  <>
                    <div className="field">
                      <label>接口地址</label>
                      <input value={item.baseUrl} onChange={(event) => patch(item.id, { baseUrl: event.target.value })} />
                    </div>
                    <div className="field">
                      <label>上下文窗口</label>
                      <input
                        value={item.contextWindow}
                        onChange={(event) => patch(item.id, { contextWindow: Number(event.target.value) || 0 })}
                      />
                      <span className="hint">用于压缩阈值与费用统计</span>
                    </div>
                    <div className="field">
                      <label>思考档位</label>
                      <select
                        value={item.thinking}
                        onChange={(event) => patch(item.id, { thinking: event.target.value as DemoModel["thinking"] })}
                      >
                        <option value="off">关闭</option>
                        <option value="on">开启</option>
                        <option value="adaptive">自适应</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>能力</label>
                      <div className="cap-row">
                        {["工具调用", "视觉", "思考", "缓存"].map((capability) => (
                          <span
                            key={capability}
                            className={`cap${item.capabilities.includes(capability) ? " is-on" : ""}`}
                          >
                            {capability}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="field is-wide">
                      <label>费用（每百万 token，美元）</label>
                      <div className="cost-table">
                        {(
                          [
                            ["input", "输入"],
                            ["output", "输出"],
                            ["cacheRead", "缓存读"],
                            ["cacheWrite", "缓存写"],
                          ] as const
                        ).map(([key, label]) => (
                          <div className="cost-cell" key={key}>
                            <span>{label}</span>
                            <b>${item.cost[key]}</b>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : null}

                {isAgent(item) ? (
                  <>
                    <div className="field">
                      <label>使用模型</label>
                      <select value={item.model} onChange={(event) => patch(item.id, { model: event.target.value })}>
                        {demoModels.map((model) => (
                          <option key={model.id} value={model.name}>
                            {model.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field is-wide">
                      <label>说明</label>
                      <input value={item.desc} onChange={(event) => patch(item.id, { desc: event.target.value })} />
                    </div>
                    <div className="field is-wide">
                      <label>系统提示词</label>
                      <textarea
                        rows={7}
                        value={item.prompt}
                        onChange={(event) => patch(item.id, { prompt: event.target.value })}
                      />
                    </div>
                  </>
                ) : null}

                {!isModel(item) && !isAgent(item) ? (
                  <>
                    <div className="field">
                      <label>版本</label>
                      <input
                        value={(item as DemoPlugin).version}
                        onChange={(event) => patch(item.id, { version: event.target.value })}
                      />
                    </div>
                    <div className="field is-wide">
                      <label>说明</label>
                      <input value={item.desc} onChange={(event) => patch(item.id, { desc: event.target.value })} />
                    </div>
                    <div className="field is-wide">
                      <label>配置（JSON）</label>
                      <textarea
                        rows={7}
                        value={(item as DemoPlugin).config}
                        onChange={(event) => patch(item.id, { config: event.target.value })}
                      />
                    </div>
                  </>
                ) : null}
              </div>

              <div className="detail-foot">
                <button className="btn btn-sm" onClick={() => remove(item.id)}>
                  删除
                </button>
                <span className="spacer" />
                <span className="saved">{saved ? "✓ 已保存" : ""}</span>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setSaved(true);
                    showToast(`已保存 ${item.name}`);
                  }}
                >
                  保存
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};

/* ───────── 密钥 ───────── */

const KeysPage = (): JSX.Element => {
  const showToast = useUiStore((state) => state.showToast);
  const [keys, setKeys] = useState(() => ({
    tts: { ...demoKeys.tts },
    search: { ...demoKeys.search },
  }));
  const [secrets, setSecrets] = useState<Record<string, string>>({ tts: "", search: "" });

  const update = (id: "tts" | "search", changes: Partial<(typeof keys)["tts"]>): void => {
    setKeys((current) => ({ ...current, [id]: { ...current[id], ...changes } }));
  };

  return (
    <div className="settings-page" data-settings-page="keys">
      <p className="settings-intro">
        TTS 与联网搜索的 API 密钥。保存在本机全局，不写进项目，会话启动时读取。已保存的密钥只显示末四位。
      </p>
      <div className="keys-grid" id="keysGrid">
        {(["tts", "search"] as const).map((id) => {
          const key = keys[id];
          return (
            <div className="key-card" key={id}>
              <div className="key-card-head">
                <b>{key.title}</b>
                <span className="spacer" />
                {key.set ? (
                  <span className="key-state is-set">已保存（{key.hint}）</span>
                ) : (
                  <span className="key-state">未保存</span>
                )}
              </div>
              <div className="key-field">
                <label>地址</label>
                <input
                  data-key-url-input={id}
                  value={key.url}
                  placeholder={key.urlPlaceholder}
                  spellCheck={false}
                  onChange={(event) => update(id, { url: event.target.value })}
                />
              </div>
              <div className="key-field">
                <label>API 密钥</label>
                <input
                  data-key-secret={id}
                  type="password"
                  value={secrets[id] ?? ""}
                  placeholder={key.set ? `已保存（${key.hint}）— 输入新值可替换` : "粘贴密钥"}
                  spellCheck={false}
                  onChange={(event) => setSecrets((current) => ({ ...current, [id]: event.target.value }))}
                />
              </div>
              <div className="key-actions">
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    update(id, { set: false, hint: "" });
                    showToast("密钥已清除");
                  }}
                >
                  清除
                </button>
                <span className="spacer" />
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const secret = (secrets[id] ?? "").trim();
                    if (secret) update(id, { set: true, hint: secret.slice(-4) });
                    setSecrets((current) => ({ ...current, [id]: "" }));
                    showToast("密钥已保存");
                  }}
                >
                  保存
                </button>
              </div>
              <div className="providers">
                <span className="providers-label">{key.providersLabel}</span>
                {key.providers.map((provider) => (
                  <button
                    key={provider.url}
                    className="provider"
                    onClick={() => {
                      update(id, { url: provider.url });
                      showToast("已填入地址");
                    }}
                  >
                    <span>{provider.name}</span>
                    <code>{provider.url}</code>
                    <span className="fmt">{provider.fmt}</span>
                  </button>
                ))}
                <span className="providers-hint">{key.providersHint}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ───────── 壳 ───────── */

export const SettingsDialog = ({
  theme,
  onPickTheme,
}: {
  theme: string;
  onPickTheme: (id: string) => void;
}): JSX.Element => {
  const open = useUiStore((state) => state.settingsOpen);
  const closeSettings = useUiStore((state) => state.closeSettings);
  const tab = useUiStore((state) => state.settingsTab);
  const setSettingsTab = useUiStore((state) => state.setSettingsTab);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") closeSettings();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closeSettings]);

  return (
    <div className={`sheet${open ? " is-open" : ""}`} id="settings" role="dialog" aria-modal="true" aria-label="设置">
      <div className="sheet-backdrop" data-close-sheet="settings" onClick={closeSettings} />
      <div className="sheet-panel settings-panel">
        <div className="settings-head">
          <b>设置</b>
          <nav className="settings-tabs" id="settingsTabs" aria-label="设置分区">
            {SETTINGS_TABS.map((item) => (
              <button
                key={item.id}
                className={`settings-tab${tab === item.id ? " is-active" : ""}`}
                data-settings-tab={item.id}
                onClick={() => setSettingsTab(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <button className="icon-btn" data-close-sheet="settings" aria-label="关闭" onClick={closeSettings}>
            <IconClose />
          </button>
        </div>

        <div className="settings-body" ref={bodyRef}>
          {tab === "general" ? <GeneralPage theme={theme} onPickTheme={onPickTheme} /> : null}
          {tab === "models" ? <ConfigPage kind="models" /> : null}
          {tab === "agents" ? <ConfigPage kind="agents" /> : null}
          {tab === "plugins" ? <ConfigPage kind="plugins" /> : null}
          {tab === "keys" ? <KeysPage /> : null}
        </div>
      </div>
    </div>
  );
};
