/**
 * 设置面板（原型 `div#settings`）：常规 / 模型 / 子代理 / 插件 / 密钥 五个分区。
 *
 * - 常规：主题与发送按键是真的（localStorage）；内置工具开关写服务端设置；
 * - 模型：厂商列表 + 凭据状态 + 自定义 OpenAI 兼容端点。**不展示能力 / 费用**（目录里没有可信数据）；
 * - 密钥：模型厂商 API Key（keys.json，只回末四位）+ TTS / 联网搜索（app-keys.json）；
 * - 子代理 / 插件：内核还没有对应机制，保留入口并明确标注未接入。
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
import { THEMES } from "../data/themes.ts";
import { api } from "../store/api.ts";
import { useStudioStore } from "../store/studioStore.ts";
import { useUiStore, type SettingsTab } from "../store/uiStore.ts";

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: JSX.Element }[] = [
  { id: "general", label: "常规", icon: <IconSliders size={15} /> },
  { id: "models", label: "模型", icon: <IconChip size={15} /> },
  { id: "agents", label: "子代理", icon: <IconBot size={15} /> },
  { id: "plugins", label: "插件", icon: <IconPlug size={15} /> },
  { id: "keys", label: "密钥", icon: <IconKey size={15} /> },
];

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_DISABLED: string[] = [];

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

  const tools = useStudioStore((state) => state.tools);
  const disabledTools = useStudioStore((state) => state.settings?.disabledTools ?? NO_DISABLED);
  const toggleTool = useStudioStore((state) => state.toggleTool);
  const studioToast = useStudioStore((state) => state.showToast);

  return (
    <div className="settings-page" data-settings-page="general">
      <section className="settings-group">
        <h3>外观</h3>
        <p className="settings-note">主题会立刻应用到整个创作台。</p>
        <div className="theme-grid" id="themeGrid" role="radiogroup" aria-label="外观">
          {THEMES.map((item) => (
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
        <p className="settings-note">停用的工具不会出现在新会话的工具声明里；保存到本机设置。</p>
        <div className="tool-chips" id="toolChips">
          {tools.map((tool) => {
            const on = !disabledTools.includes(tool.name);
            return (
              <button
                key={tool.name}
                className={`tool-chip${on ? " is-on" : ""}`}
                aria-pressed={on}
                title={tool.description}
                onClick={() => {
                  void toggleTool(tool.name, !on)
                    .then(() => studioToast(`${tool.name}：${!on ? "已启用" : "已停用"}`))
                    .catch((error: unknown) => studioToast(error instanceof Error ? error.message : "保存失败"));
                }}
              >
                {tool.name}
              </button>
            );
          })}
          {tools.length === 0 ? <span className="settings-note">正在读取工具列表…</span> : null}
        </div>
      </section>

      <section className="settings-group">
        <h3>Shell 工具</h3>
        <p className="settings-note">当前内核没有 shell 工具，这个开关只是记在本机偏好里。</p>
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
              <span>界面文案目前只有简体中文</span>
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
                    showToast(`界面语言 ${label}（文案尚未本地化）`);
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

/* ───────── 模型 ───────── */

const ModelsPage = (): JSX.Element => {
  const providers = useStudioStore((state) => state.providers);
  const models = useStudioStore((state) => state.models);
  const settings = useStudioStore((state) => state.settings);
  const patchSettings = useStudioStore((state) => state.setDefaultModel);
  const reloadModels = useStudioStore((state) => state.reloadModels);
  const showToast = useStudioStore((state) => state.showToast);
  const openSettings = useUiStore((state) => state.openSettings);

  const custom = settings?.customEndpoint ?? null;
  const [baseUrl, setBaseUrl] = useState(custom?.baseUrl ?? "");
  const [modelId, setModelId] = useState(custom?.modelId ?? "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBaseUrl(custom?.baseUrl ?? "");
    setModelId(custom?.modelId ?? "");
  }, [custom?.baseUrl, custom?.modelId]);

  const saveCustom = (): void => {
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        await api.patchSettings({
          customEndpoint: {
            baseUrl: baseUrl.trim(),
            modelId: modelId.trim(),
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
        });
        setApiKey("");
        await reloadModels();
        showToast("自定义端点已保存");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    })();
  };

  const clearCustom = (): void => {
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        await api.patchSettings({ customEndpoint: null });
        setBaseUrl("");
        setModelId("");
        setApiKey("");
        await reloadModels();
        showToast("自定义端点已移除");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="settings-page" data-settings-page="models">
      <section className="settings-group">
        <h3>可用模型</h3>
        <p className="settings-note">
          只列出凭据配好的厂商。密钥在「密钥」分区填；配好后新会话就能用，可用模型共 {models.length} 个。
        </p>
        <div className="provider-list" id="providerList">
          {providers.map((provider) => (
            <div className={`provider-row${provider.configured ? " is-on" : ""}`} key={provider.id}>
              <div>
                <b>{provider.name}</b>
                <span>
                  {provider.modelCount} 个模型
                  {provider.baseUrl ? ` · ${provider.baseUrl}` : ""}
                </span>
              </div>
              <span className="spacer" />
              <span className={`key-state${provider.configured ? " is-set" : ""}`}>
                {provider.configured ? `已配置（${provider.source ?? "凭据"}）` : "未配置"}
              </span>
              <button className="btn btn-sm" onClick={() => openSettings("keys")}>
                {provider.configured ? "管理" : "配置"}
              </button>
            </div>
          ))}
          {providers.length === 0 ? <p className="settings-note">正在读取厂商列表…</p> : null}
        </div>
      </section>

      <section className="settings-group">
        <h3>自定义端点（OpenAI 兼容）</h3>
        <p className="settings-note">填接口地址与模型 id；密钥只写入本机 keys.json，接口不会回传。</p>
        <div className="field-grid">
          <div className="field is-wide">
            <label>接口地址</label>
            <input
              id="customBaseUrl"
              value={baseUrl}
              placeholder="例如 https://api.example.com/v1"
              spellCheck={false}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>
          <div className="field">
            <label>模型 id</label>
            <input
              id="customModelId"
              value={modelId}
              placeholder="例如 gpt-4o-mini"
              spellCheck={false}
              onChange={(event) => setModelId(event.target.value)}
            />
          </div>
          <div className="field">
            <label>API 密钥</label>
            <input
              id="customApiKey"
              type="password"
              value={apiKey}
              placeholder={custom ? "留空则保留已保存的密钥" : "粘贴密钥"}
              spellCheck={false}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </div>
        </div>
        <div className="detail-foot">
          <button className="btn btn-sm" id="customClear" disabled={busy || !custom} onClick={clearCustom}>
            移除
          </button>
          <span className="spacer" />
          {error ? <span className="saved is-error">{error}</span> : null}
          <button className="btn btn-primary" id="customSave" disabled={busy || !baseUrl.trim() || !modelId.trim()} onClick={saveCustom}>
            保存
          </button>
        </div>
      </section>

      <section className="settings-group">
        <h3>默认模型</h3>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>新会话使用</b>
              <span>{settings?.defaultModel ? `${settings.defaultModel.provider} / ${settings.defaultModel.model}` : "自动（第一个可用模型）"}</span>
            </div>
            <div className="seg" id="defaultModelSeg">
              {models.slice(0, 4).map((model) => (
                <button
                  key={`${model.provider}:${model.id}`}
                  className={settings?.defaultModel?.model === model.id ? "is-active" : undefined}
                  onClick={() => {
                    void patchSettings(model.provider, model.id)
                      .then(() => showToast(`默认模型：${model.name}`))
                      .catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "保存失败"));
                  }}
                >
                  {model.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};

/* ───────── 子代理 / 插件：未接入 ───────── */

const NotWiredPage = ({ kind }: { kind: "agents" | "plugins" }): JSX.Element => (
  <div className="settings-page" data-settings-page={kind}>
    <section className="settings-group">
      <h3>{kind === "agents" ? "子代理" : "插件"}</h3>
      <p className="settings-note" id={`${kind}Note`}>
        {kind === "agents"
          ? "当前内核还没有并行子代理（spawn_subagents）机制，这个分区未接入。资料阶段的并行采集由 agent 自己用文件工具完成。"
          : "当前内核还没有插件机制，这个分区未接入。"}
      </p>
      <div className="blank">
        <div>
          <p>未接入</p>
        </div>
      </div>
    </section>
  </div>
);

/* ───────── 密钥 ───────── */

const ProviderKeyCard = ({ providerId, name }: { providerId: string; name: string }): JSX.Element => {
  const setProviderKey = useStudioStore((state) => state.setProviderKey);
  const clearProviderKey = useStudioStore((state) => state.clearProviderKey);
  const showToast = useStudioStore((state) => state.showToast);

  const [masked, setMasked] = useState<{ set: boolean; hint?: string }>({ set: false });
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const state = await api.getProviderKey(providerId);
        if (!cancelled) setMasked({ set: state.set, ...(state.hint === undefined ? {} : { hint: state.hint }) });
      } catch {
        // 读不到就当未配置
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [providerId]);

  const run = (task: () => Promise<unknown>, okText: string): void => {
    setBusy(true);
    setError(null);
    void task()
      .then(() => {
        setSecret("");
        showToast(okText);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="key-card" data-provider-key={providerId}>
      <div className="key-card-head">
        <b>{name}</b>
        <span className="spacer" />
        {masked.set ? <span className="key-state is-set">已保存（{masked.hint}）</span> : <span className="key-state">未保存</span>}
      </div>
      <div className="key-field">
        <label>API 密钥</label>
        <input
          data-key-secret={providerId}
          type="password"
          value={secret}
          placeholder={masked.set ? `已保存（${masked.hint}）— 输入新值可替换` : "粘贴密钥"}
          spellCheck={false}
          onChange={(event) => setSecret(event.target.value)}
        />
      </div>
      <div className="key-actions">
        <button
          className="btn btn-sm"
          disabled={busy || !masked.set}
          onClick={() =>
            run(async () => {
              await clearProviderKey(providerId);
              setMasked({ set: false });
            }, "密钥已清除")
          }
        >
          清除
        </button>
        <span className="spacer" />
        {error ? <span className="saved is-error">{error}</span> : null}
        <button
          className="btn btn-primary"
          disabled={busy || !secret.trim()}
          onClick={() =>
            run(async () => {
              const next = await setProviderKey(providerId, secret.trim());
              // setState 在异步回调里要包 act（测试里会警告），这里直接同步设置
              setMasked({ set: next.set, ...(next.hint === undefined ? {} : { hint: next.hint }) });
            }, "密钥已保存")
          }
        >
          保存
        </button>
      </div>
    </div>
  );
};

const KeysPage = (): JSX.Element => {
  const providers = useStudioStore((state) => state.providers);
  const appKeys = useStudioStore((state) => state.appKeys);
  const updateAppKeys = useStudioStore((state) => state.updateAppKeys);
  const showToast = useStudioStore((state) => state.showToast);

  const [secrets, setSecrets] = useState<Record<string, string>>({ tts: "", search: "" });
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  // 首次拿到掩码时把地址填进输入框（只初始化一次，之后以用户输入为准）
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (hydrated || !appKeys) return;
    setUrls({ tts: appKeys.ttsUrl, search: appKeys.webSearchUrl });
    setHydrated(true);
  }, [appKeys, hydrated]);

  const apiKeyProviders = providers.filter((provider) => provider.id !== "custom");
  // 常用的国内厂商排前面，其余按名字
  const preferred = ["anthropic", "openai", "minimax", "minimax-cn", "deepseek", "moonshotai", "moonshotai-cn", "zai", "qwen-token-plan-cn"];
  apiKeyProviders.sort((a, b) => {
    const ai = preferred.indexOf(a.id);
    const bi = preferred.indexOf(b.id);
    if (ai === -1 && bi === -1) return a.name.localeCompare(b.name);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });

  const saveGroup = (id: "tts" | "search"): void => {
    const keyField = id === "tts" ? "ttsKey" : "webSearchKey";
    const urlField = id === "tts" ? "ttsUrl" : "webSearchUrl";
    const patch: Record<string, unknown> = { [urlField]: (urls[id] ?? "").trim() };
    const secret = (secrets[id] ?? "").trim();
    if (secret) patch[keyField] = secret;
    setBusy(id);
    setError(null);
    void updateAppKeys(patch)
      .then(() => {
        setSecrets((current) => ({ ...current, [id]: "" }));
        showToast("密钥已保存");
      })
      .catch((cause: unknown) =>
        setError({ id, message: cause instanceof Error ? cause.message : String(cause) }),
      )
      .finally(() => setBusy(null));
  };

  const clearGroup = (id: "tts" | "search"): void => {
    setBusy(id);
    setError(null);
    void updateAppKeys({ [id === "tts" ? "ttsKey" : "webSearchKey"]: "" })
      .then(() => showToast("密钥已清除"))
      .catch((cause: unknown) => setError({ id, message: cause instanceof Error ? cause.message : String(cause) }))
      .finally(() => setBusy(null));
  };

  const groups = [
    {
      id: "tts" as const,
      title: "TTS（视频朗读）",
      state: appKeys?.ttsKey ?? { set: false },
      placeholder: "例如 https://api.minimax.cn/v1/t2a_v2",
      providersLabel: "常用 TTS 服务",
      providersHint: "点击地址可填入上方「地址」框。密钥格式见各项标注。",
      providers: [
        { name: "MiniMax（国内）", url: "https://api.minimax.cn/v1/t2a_v2", fmt: "API Key" },
        {
          name: "阿里云 CosyVoice（百炼）",
          url: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
          fmt: "DashScope API Key",
        },
        { name: "火山引擎（豆包）", url: "https://openspeech.bytedance.com/api/v1/tts", fmt: "appid:token" },
        { name: "腾讯云", url: "https://tts.tencentcloudapi.com", fmt: "SecretId:SecretKey" },
      ],
    },
    {
      id: "search" as const,
      title: "联网搜索",
      state: appKeys?.webSearchKey ?? { set: false },
      placeholder: "例如 https://api.bocha.cn/v1/web-search",
      providersLabel: "常用联网搜索服务",
      providersHint: "点击地址可填入上方「地址」框。密钥格式见各项标注。",
      providers: [
        { name: "博查 Bocha（国内）", url: "https://api.bocha.cn/v1/web-search", fmt: "API Key" },
        { name: "Tavily", url: "https://api.tavily.com/search", fmt: "API Key" },
        { name: "Serper（Google）", url: "https://google.serper.dev/search", fmt: "API Key" },
      ],
    },
  ];

  return (
    <div className="settings-page" data-settings-page="keys">
      <p className="settings-intro">
        密钥都只存在本机：模型厂商写在 <code>~/.flying-free/keys.json</code>，TTS / 联网搜索写在{" "}
        <code>~/.flying-free/app-keys.json</code>（0600）。接口只回传"是否已保存"和末四位。
      </p>

      <section className="settings-group">
        <h3>模型厂商 API Key</h3>
        <div className="keys-grid" id="providerKeysGrid">
          {apiKeyProviders.slice(0, 12).map((provider) => (
            <ProviderKeyCard key={provider.id} providerId={provider.id} name={provider.name} />
          ))}
          {apiKeyProviders.length === 0 ? <p className="settings-note">正在读取厂商列表…</p> : null}
        </div>
      </section>

      <section className="settings-group">
        <h3>独立服务密钥</h3>
        <p className="settings-note">
          TTS 与联网搜索的 key + 地址。内核目前没有调用它们的工具，先按需保存，等对应工具接入后生效。
        </p>
        <div className="keys-grid" id="keysGrid">
          {groups.map((group) => (
            <div className="key-card" key={group.id}>
              <div className="key-card-head">
                <b>{group.title}</b>
                <span className="spacer" />
                {group.state.set ? (
                  <span className="key-state is-set">已保存（{group.state.hint}）</span>
                ) : (
                  <span className="key-state">未保存</span>
                )}
              </div>
              <div className="key-field">
                <label>地址</label>
                <input
                  data-key-url-input={group.id}
                  value={urls[group.id] ?? ""}
                  placeholder={group.placeholder}
                  spellCheck={false}
                  onChange={(event) => setUrls((current) => ({ ...current, [group.id]: event.target.value }))}
                />
              </div>
              <div className="key-field">
                <label>API 密钥</label>
                <input
                  data-key-secret={group.id}
                  type="password"
                  value={secrets[group.id] ?? ""}
                  placeholder={group.state.set ? `已保存（${group.state.hint}）— 输入新值可替换` : "粘贴密钥"}
                  spellCheck={false}
                  onChange={(event) => setSecrets((current) => ({ ...current, [group.id]: event.target.value }))}
                />
              </div>
              <div className="key-actions">
                <button className="btn btn-sm" disabled={busy === group.id || !group.state.set} onClick={() => clearGroup(group.id)}>
                  清除
                </button>
                <span className="spacer" />
                {error?.id === group.id ? <span className="saved is-error">{error.message}</span> : null}
                <button className="btn btn-primary" disabled={busy === group.id} onClick={() => saveGroup(group.id)}>
                  保存
                </button>
              </div>
              <div className="providers">
                <span className="providers-label">{group.providersLabel}</span>
                {group.providers.map((provider) => (
                  <button
                    key={provider.url}
                    className="provider"
                    onClick={() => {
                      setUrls((current) => ({ ...current, [group.id]: provider.url }));
                      showToast("已填入地址");
                    }}
                  >
                    <span>{provider.name}</span>
                    <code>{provider.url}</code>
                    <span className="fmt">{provider.fmt}</span>
                  </button>
                ))}
                <span className="providers-hint">{group.providersHint}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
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
          {tab === "models" ? <ModelsPage /> : null}
          {tab === "agents" ? <NotWiredPage kind="agents" /> : null}
          {tab === "plugins" ? <NotWiredPage kind="plugins" /> : null}
          {tab === "keys" ? <KeysPage /> : null}
        </div>
      </div>
    </div>
  );
};
