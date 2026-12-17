/**
 * 设置面板（原型 `div#settings`）：常规 / 模型 / 子代理 / 密钥 四个分区。
 *
 * - 常规：主题与发送按键是真的（localStorage）；内置工具开关写服务端设置；
 * - 模型：用户自己配的 LLM 端点（协议 + 地址 + 密钥 + 多个模型），支持探测模型列表；**不展示能力 / 费用**；
 * - 密钥：只管 TTS / 联网搜索（app-keys.json）——LLM 的密钥跟着端点走，在「模型」分区配；
 * - 子代理：说明 + 开关（spawn_subagents）。
 */
import { useEffect, useRef, useState, type JSX } from "react";
import {
  IconBot,
  IconCheck,
  IconChip,
  IconClose,
  IconKey,
  IconPlus,
  IconSliders,
} from "../common/icons.tsx";
import { THEMES } from "../data/themes.ts";
import { api, type EndpointInput, type ProbeEndpointInput } from "../store/api.ts";
import { useStudioStore } from "../store/studioStore.ts";
import type { EndpointInfo, LlmEndpointModel, LlmProtocol, ModelInfo, ProbeModelInfo } from "../store/protocol.ts";
import { useUiStore, type SettingsTab } from "../store/uiStore.ts";

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: JSX.Element }[] = [
  { id: "general", label: "常规", icon: <IconSliders size={15} /> },
  { id: "models", label: "模型", icon: <IconChip size={15} /> },
  { id: "agents", label: "子代理", icon: <IconBot size={15} /> },
  { id: "keys", label: "密钥", icon: <IconKey size={15} /> },
];

/** 选择器里不能用 `?? []`：每次都是新引用，zustand 会判定状态一直在变 → 无限重渲染。 */
const NO_DISABLED: string[] = [];

/** 单次运行最大回合数：和服务端 `settings.ts` 的默认值 / 范围保持一致。 */
const TURNS_DEFAULT = 60;
const TURNS_MIN = 1;
const TURNS_MAX = 500;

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

  const settingsMaxTurns = useStudioStore((state) => state.settings?.maxTurns ?? TURNS_DEFAULT);
  const setMaxTurns = useStudioStore((state) => state.setMaxTurns);
  const [turnsDraft, setTurnsDraft] = useState(String(settingsMaxTurns));
  // 设置从服务端回来 / 别处改过：输入框跟上真实值
  useEffect(() => {
    setTurnsDraft(String(settingsMaxTurns));
  }, [settingsMaxTurns]);

  const saveMaxTurns = (): void => {
    const value = Number(turnsDraft.trim());
    if (!Number.isInteger(value) || value < TURNS_MIN || value > TURNS_MAX) {
      studioToast(`最大回合数需为 ${TURNS_MIN}–${TURNS_MAX} 的整数`);
      return;
    }
    void setMaxTurns(value)
      .then(() => studioToast(`最大回合数：${value} 轮`))
      .catch((error: unknown) => studioToast(error instanceof Error ? error.message : "保存失败"));
  };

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
        <h3>运行</h3>
        <p className="settings-note">
          单次运行里模型最多连续执行多少轮（一轮 = 一次回复 + 它的工具调用）。到上限会停下并提示
          「超过 N 轮，本次运行结束」，并告诉你在这里调整；下一条消息重新计数。改完对当前会话也立刻生效。
        </p>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>单次运行最大回合数</b>
              <span>
                默认 {TURNS_DEFAULT}，可设 {TURNS_MIN}–{TURNS_MAX}
              </span>
            </div>
            <div className="turns-editor">
              <input
                id="maxTurnsInput"
                data-max-turns-input
                type="number"
                min={TURNS_MIN}
                max={TURNS_MAX}
                step={1}
                aria-label="单次运行最大回合数"
                value={turnsDraft}
                onChange={(event) => setTurnsDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") saveMaxTurns();
                }}
              />
              <button className="btn btn-sm" id="maxTurnsSave" onClick={saveMaxTurns}>
                保存
              </button>
            </div>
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

/* ───────── 模型：用户自己配的 LLM 端点（一个端点挂多个模型） ───────── */

const PROTOCOLS: { value: LlmProtocol; label: string; placeholder: string; hint: string }[] = [
  {
    value: "openai-completions",
    label: "OpenAI Chat Completions",
    placeholder: "例如 https://api.deepseek.com/v1",
    hint: "请求 {接口地址}/chat/completions，Bearer 鉴权",
  },
  {
    value: "openai-responses",
    label: "OpenAI Responses",
    placeholder: "例如 https://api.openai.com/v1",
    hint: "请求 {接口地址}/responses，Bearer 鉴权",
  },
  {
    value: "anthropic-messages",
    label: "Anthropic Messages",
    placeholder: "例如 https://api.anthropic.com（不带 /v1）",
    hint: "请求 {接口地址}/v1/messages，x-api-key 鉴权",
  },
];

const protocolOption = (protocol: LlmProtocol): (typeof PROTOCOLS)[number] =>
  PROTOCOLS.find((item) => item.value === protocol) ?? PROTOCOLS[0]!;

const protocolLabel = (protocol: LlmProtocol): string => protocolOption(protocol).label;

const formatWindow = (tokens: number): string =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
    : `${Math.round(tokens / 1000)}k`;

interface EndpointForm {
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  models: LlmEndpointModel[];
}

const EMPTY_FORM: EndpointForm = {
  name: "",
  protocol: "openai-completions",
  baseUrl: "",
  apiKey: "",
  models: [],
};

const formOf = (endpoint: EndpointInfo): EndpointForm => ({
  name: endpoint.name ?? "",
  protocol: endpoint.protocol,
  baseUrl: endpoint.baseUrl,
  apiKey: "",
  models: endpoint.models.map((model) => ({ ...model })),
});

/** 一个端点的表单：新增时是空表单，编辑时带上原值。密钥只发不收。 */
const EndpointEditor = ({
  endpoint,
  onDone,
}: {
  /** null = 新增 */
  endpoint: EndpointInfo | null;
  onDone: () => void;
}): JSX.Element => {
  const createEndpoint = useStudioStore((state) => state.createEndpoint);
  const updateEndpoint = useStudioStore((state) => state.updateEndpoint);
  const showToast = useStudioStore((state) => state.showToast);

  const [form, setForm] = useState<EndpointForm>(() => (endpoint ? formOf(endpoint) : EMPTY_FORM));
  /** 编辑时勾了"清除密钥"：留空不再是保留，而是清掉（本地 keyless 端点） */
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [candidates, setCandidates] = useState<ProbeModelInfo[] | null>(null);
  const [query, setQuery] = useState("");
  const [manualId, setManualId] = useState("");

  const patch = <K extends keyof EndpointForm>(key: K, value: EndpointForm[K]): void =>
    setForm((current) => ({ ...current, [key]: value }));

  const selectedIds = new Set(form.models.map((model) => model.id));

  const toggleModel = (model: LlmEndpointModel): void => {
    setForm((current) => {
      if (current.models.some((item) => item.id === model.id)) {
        return { ...current, models: current.models.filter((item) => item.id !== model.id) };
      }
      return {
        ...current,
        models: [...current.models, { id: model.id, ...(model.name ? { name: model.name } : {}) }],
      };
    });
  };

  const addManualModel = (): void => {
    const id = manualId.trim();
    if (!id) return;
    if (!selectedIds.has(id)) patch("models", [...form.models, { id }]);
    setManualId("");
  };

  const keyword = query.trim().toLowerCase();
  const filtered = (candidates ?? []).filter((model) => {
    if (!keyword) return true;
    return model.id.toLowerCase().includes(keyword) || (model.name ?? "").toLowerCase().includes(keyword);
  });

  /** 把当前筛选出来的候选都勾上（已选的保持不动）。 */
  const selectVisible = (): void => {
    setForm((current) => {
      const known = new Set(current.models.map((model) => model.id));
      const added = filtered
        .filter((model) => !known.has(model.id))
        .map((model) => ({ id: model.id, ...(model.name ? { name: model.name } : {}) }));
      return added.length === 0 ? current : { ...current, models: [...current.models, ...added] };
    });
  };

  const probe = (): void => {
    setProbing(true);
    setError(null);
    const input: ProbeEndpointInput = {
      baseUrl: form.baseUrl.trim(),
      protocol: form.protocol,
      // 编辑已有端点且没改密钥：让服务端用 keys.json 里已存的那份，密钥不回传
      ...(clearKey
        ? { apiKey: "" }
        : form.apiKey.trim()
          ? { apiKey: form.apiKey.trim() }
          : endpoint
            ? { endpointId: endpoint.id }
            : {}),
    };
    void api
      .probeEndpoint(input)
      .then(({ models }) => {
        setCandidates(models);
        if (models.length === 0) setError("接口没有返回该协议可用的模型；可以在下面手动填模型 id");
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setProbing(false));
  };

  const submit = (): void => {
    setBusy(true);
    setError(null);
    const input: EndpointInput = {
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      models: form.models.map((model) => ({ id: model.id, ...(model.name ? { name: model.name } : {}) })),
      ...(form.name.trim() ? { name: form.name.trim() } : {}),
      // 留空 = 保留已保存的密钥（编辑）/ 不设密钥（新增）；勾了清除才发空串
      ...(clearKey ? { apiKey: "" } : form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
    };
    void (async () => {
      try {
        if (endpoint) await updateEndpoint(endpoint.id, input);
        else await createEndpoint(input);
        showToast(endpoint ? "端点已保存" : "端点已添加");
        onDone();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    })();
  };

  const id = endpoint ? `endpoint-${endpoint.id}` : "endpoint-new";
  const option = protocolOption(form.protocol);
  return (
    <div className="endpoint-editor" data-endpoint-editor={endpoint?.id ?? "new"}>
      <div className="field-grid">
        <div className="field">
          <label htmlFor={`${id}-name`}>名称（可选）</label>
          <input
            id={`${id}-name`}
            value={form.name}
            placeholder="例如 DeepSeek"
            spellCheck={false}
            onChange={(event) => patch("name", event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-protocol`}>协议</label>
          <select
            id={`${id}-protocol`}
            value={form.protocol}
            onChange={(event) => {
              patch("protocol", event.target.value as LlmProtocol);
              // 候选列表是按协议过滤过的：换协议后要重新探测
              setCandidates(null);
              setError(null);
            }}
          >
            {PROTOCOLS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <span className="hint">{option.hint}</span>
        </div>
        <div className="field is-wide">
          <label htmlFor={`${id}-url`}>接口地址</label>
          <input
            id={`${id}-url`}
            value={form.baseUrl}
            placeholder={option.placeholder}
            spellCheck={false}
            onChange={(event) => patch("baseUrl", event.target.value)}
          />
        </div>
        <div className="field is-wide">
          <label htmlFor={`${id}-key`}>API 密钥</label>
          <input
            id={`${id}-key`}
            type="password"
            value={form.apiKey}
            disabled={clearKey}
            placeholder={
              endpoint?.key.set ? `已保存（${endpoint.key.hint}）— 留空则保留` : "粘贴密钥；本地端点可留空"
            }
            spellCheck={false}
            onChange={(event) => patch("apiKey", event.target.value)}
          />
          <span className="hint">密钥只写入本机 keys.json，接口不会回传。</span>
          {endpoint?.key.set ? (
            <label className="endpoint-clear-key">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(event) => setClearKey(event.target.checked)}
              />
              <span>清除已保存的密钥（本地端点不需要鉴权时用）</span>
            </label>
          ) : null}
        </div>

        <div className="endpoint-probe">
          <div className="endpoint-probe-bar">
            <button
              className="btn btn-sm"
              type="button"
              data-endpoint-probe
              disabled={probing || !form.baseUrl.trim()}
              onClick={probe}
            >
              {probing ? "探测中…" : "探测模型"}
            </button>
            <span className="hint">
              {candidates === null
                ? "填好协议、地址和密钥后探测，勾选要用的模型；探测不到也可以手动填 id"
                : `探测到 ${candidates.length} 个模型，已选 ${form.models.length} 个`}
            </span>
          </div>

          {form.models.length > 0 ? (
            <div className="endpoint-selected" data-selected-models>
              {form.models.map((model) => (
                <span className="model-chip" data-selected-model={model.id} key={model.id}>
                  <span>{model.id}</span>
                  <button type="button" aria-label={`移除 ${model.id}`} onClick={() => toggleModel(model)}>
                    <IconClose size={11} />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span className="hint">还没有选择模型（至少选一个才能保存）。</span>
          )}

          {candidates !== null ? (
            <div className="probe-panel">
              <div className="probe-toolbar">
                <input
                  data-probe-query
                  value={query}
                  placeholder={`搜索 ${candidates.length} 个模型…`}
                  spellCheck={false}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <button type="button" className="btn btn-sm" disabled={filtered.length === 0} onClick={selectVisible}>
                  全选当前列表
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={form.models.length === 0}
                  onClick={() => patch("models", [])}
                >
                  清空已选
                </button>
              </div>
              {filtered.length === 0 ? (
                <div className="probe-empty">{candidates.length === 0 ? "没有可用的模型" : "没有匹配的模型"}</div>
              ) : (
                <div className="probe-list">
                  {filtered.map((model) => (
                    <label className="probe-item" key={model.id} data-probe-model={model.id}>
                      <input type="checkbox" checked={selectedIds.has(model.id)} onChange={() => toggleModel(model)} />
                      <span className="probe-item-main">
                        <b>{model.id}</b>
                        {model.name ? <span>{model.name}</span> : null}
                      </span>
                      <span className="probe-meta">
                        {[
                          model.contextWindow === undefined ? null : `${formatWindow(model.contextWindow)} 上下文`,
                          model.reasoning ? "推理" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          <div className="endpoint-manual">
            <input
              id={`${id}-manual-model`}
              value={manualId}
              placeholder="手动填模型 id，例如 deepseek-chat"
              spellCheck={false}
              onChange={(event) => setManualId(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addManualModel();
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              data-endpoint-add-model
              disabled={!manualId.trim()}
              onClick={addManualModel}
            >
              <IconPlus size={12} />
              <span>加模型</span>
            </button>
          </div>

          {error ? <span className="saved is-error">{error}</span> : null}
        </div>
      </div>
      <div className="detail-foot">
        <button className="btn btn-sm" disabled={busy} onClick={onDone}>
          取消
        </button>
        <span className="spacer" />
        <button
          className="btn btn-primary"
          data-endpoint-save
          disabled={busy || !form.baseUrl.trim() || form.models.length === 0}
          onClick={submit}
        >
          {endpoint ? "保存" : "添加"}
        </button>
      </div>
    </div>
  );
};

const ModelsPage = (): JSX.Element => {
  const endpoints = useStudioStore((state) => state.endpoints);
  const models = useStudioStore((state) => state.models);
  const settings = useStudioStore((state) => state.settings);
  const setDefaultModel = useStudioStore((state) => state.setDefaultModel);
  const deleteEndpoint = useStudioStore((state) => state.deleteEndpoint);
  const showToast = useStudioStore((state) => state.showToast);

  /** 正在编辑的端点 id；`"new"` = 新增；null = 都收起 */
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = (endpoint: EndpointInfo): void => {
    setRemoving(endpoint.id);
    void deleteEndpoint(endpoint.id)
      .then(() => showToast(`已删除 ${endpoint.name ?? endpoint.id}`))
      .catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "删除失败"))
      .finally(() => setRemoving(null));
  };

  // 默认模型按端点（provider）分组；模型 id 里可能有任意字符，用 NUL 拼 key 避免歧义
  const modelKey = (model: { provider: string; id: string }): string => `${model.provider}\u0000${model.id}`;
  const currentKey = settings?.defaultModel
    ? `${settings.defaultModel.provider}\u0000${settings.defaultModel.model}`
    : "";
  const groupMap = new Map<string, { provider: string; providerName: string; models: ModelInfo[] }>();
  for (const model of models) {
    const group = groupMap.get(model.provider);
    if (group) group.models.push(model);
    else groupMap.set(model.provider, { provider: model.provider, providerName: model.providerName, models: [model] });
  }
  const groups = [...groupMap.values()];
  const currentAvailable = groups.some((group) => group.models.some((model) => modelKey(model) === currentKey));

  return (
    <div className="settings-page" data-settings-page="models">
      <section className="settings-group">
        <h3>LLM 端点</h3>
        <p className="settings-note">
          模型完全由你自己配：选协议、填接口地址与密钥，探测并勾选要用的模型（一个端点可以挂多个模型），保存后新会话就能用。
          密钥只存在本机 keys.json，接口不会回传。
        </p>
        <div className="endpoint-list" id="endpointList">
          {endpoints.map((endpoint) => (
            <div className="endpoint-item" data-endpoint={endpoint.id} key={endpoint.id}>
              {editing === endpoint.id ? (
                <EndpointEditor endpoint={endpoint} onDone={() => setEditing(null)} />
              ) : (
                <div className="endpoint-row">
                  <div className="endpoint-main">
                    <b>{endpoint.name ?? endpoint.id}</b>
                    <span>
                      {protocolLabel(endpoint.protocol)} · {endpoint.models.length} 个模型 · {endpoint.baseUrl}
                    </span>
                    <span className="endpoint-models" title={endpoint.models.map((model) => model.id).join(" / ")}>
                      {endpoint.models.map((model) => model.id).join(" / ")}
                    </span>
                  </div>
                  <span className={`key-state${endpoint.key.set ? " is-set" : ""}`}>
                    {endpoint.key.set ? `已保存（${endpoint.key.hint}）` : "无密钥"}
                  </span>
                  <button className="btn btn-sm" data-endpoint-manage={endpoint.id} onClick={() => setEditing(endpoint.id)}>
                    管理
                  </button>
                  <button
                    className="btn btn-sm"
                    data-endpoint-remove={endpoint.id}
                    disabled={removing === endpoint.id}
                    onClick={() => remove(endpoint)}
                  >
                    删除
                  </button>
                </div>
              )}
            </div>
          ))}
          {endpoints.length === 0 ? (
            <p className="settings-note" data-endpoint-empty>
              还没有端点。点下面的「添加端点」配第一个。
            </p>
          ) : null}
        </div>
        {editing === "new" ? (
          <EndpointEditor endpoint={null} onDone={() => setEditing(null)} />
        ) : (
          <button className="btn btn-sm" id="endpointAdd" onClick={() => setEditing("new")}>
            <IconPlus size={13} />
            <span>添加端点</span>
          </button>
        )}
      </section>

      <section className="settings-group">
        <h3>默认模型</h3>
        <p className="settings-note">新会话使用；可用模型共 {models.length} 个。</p>
        <div className="settings-rows">
          <div className="settings-row">
            <div>
              <b>新会话使用</b>
              <span>
                {settings?.defaultModel
                  ? `${settings.defaultModel.provider} / ${settings.defaultModel.model}`
                  : "自动（第一个可用模型）"}
              </span>
            </div>
            <select
              className="settings-select"
              id="defaultModelSelect"
              aria-label="默认模型"
              disabled={models.length === 0}
              value={currentAvailable ? currentKey : ""}
              onChange={(event) => {
                const picked = models.find((model) => modelKey(model) === event.target.value);
                if (!picked) return;
                void setDefaultModel(picked.provider, picked.id)
                  .then(() => showToast(`默认模型：${picked.name}`))
                  .catch((cause: unknown) => showToast(cause instanceof Error ? cause.message : "保存失败"));
              }}
            >
              {models.length === 0 ? <option value="">还没有可用模型</option> : null}
              {models.length > 0 && !currentAvailable ? (
                <option value="">
                  {settings?.defaultModel
                    ? `${settings.defaultModel.provider} / ${settings.defaultModel.model}（不可用）`
                    : "自动（第一个可用模型）"}
                </option>
              ) : null}
              {groups.map((group) => (
                <optgroup key={group.provider} label={group.providerName}>
                  {group.models.map((model) => (
                    <option key={modelKey(model)} value={modelKey(model)}>
                      {model.id === model.name ? model.id : `${model.name}（${model.id}）`}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
        </div>
      </section>
    </div>
  );
};

/* ───────── 子代理：说明 + 开关（开关就是「常规 › 内置工具」里的 spawn_subagents） ───────── */

const AgentsPage = (): JSX.Element => {
  const disabledTools = useStudioStore((state) => state.settings?.disabledTools ?? NO_DISABLED);
  const toggleTool = useStudioStore((state) => state.toggleTool);
  const showToast = useStudioStore((state) => state.showToast);
  const on = !disabledTools.includes("spawn_subagents");

  return (
    <div className="settings-page" data-settings-page="agents">
      <section className="settings-group">
        <h3>并行子代理</h3>
        <p className="settings-note" id="agentsNote">
          agent 可以用 <code>spawn_subagents</code> 把互相独立的子任务（并行调研、并行出帧）同时交给几个子代理，
          只把每个的结论摘要带回对话，省上下文。对话里会显示子任务条：名字 · 状态 · 耗时。
        </p>
        <ul className="settings-list" id="agentsFacts">
          <li>同时最多跑 3 个（agent 可调到 5），一次最多 8 个子任务。</li>
          <li>子代理用当前会话的模型，只有读文件 / 联网工具；出帧类任务才可写文件。</li>
          <li>子代理不能提问、不能再起子代理；点「停止」会一起取消。</li>
          <li>每个子代理的完整记录在会话目录的 <code>sub/</code> 下，不进主对话。</li>
        </ul>
        <label className="settings-row">
          <input
            type="checkbox"
            id="agentsToggle"
            checked={on}
            onChange={() =>
              void toggleTool("spawn_subagents", !on).catch((cause: unknown) =>
                showToast(cause instanceof Error ? cause.message : "保存失败"),
              )
            }
          />
          <span>允许 agent 使用并行子代理</span>
        </label>
      </section>
    </div>
  );
};

/* ───────── 密钥 ───────── */

const KeysPage = (): JSX.Element => {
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
        这里是 TTS 与联网搜索的 key + 地址，只存在本机 <code>~/.flying-free/app-keys.json</code>（0600）。
        接口只回传"是否已保存"和末四位。LLM 的密钥跟着端点走，在「模型」分区配。
      </p>

      <section className="settings-group">
        <h3>独立服务密钥</h3>
        <p className="settings-note">
          联网搜索已接入 agent（博查 / Tavily / Serper）；TTS 目前只适配 MiniMax，其它服务商先保存，适配后生效。
          <br />
          地址和 key 两样都填了，agent 才会拿到 web_search 工具；没填齐时它根本不会被声明，也就不会去搜。填完从下一条消息起生效。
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
          {tab === "agents" ? <AgentsPage /> : null}
          {tab === "keys" ? <KeysPage /> : null}
        </div>
      </div>
    </div>
  );
};
