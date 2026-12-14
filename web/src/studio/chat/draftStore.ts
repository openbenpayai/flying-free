/**
 * 输入台的本地草稿（`localStorage`）。
 *
 * 用户可能花十分钟写一段创作需求，任何一次失败（没配模型、会话没建起来、网络断了、
 * 手滑刷新了页面）都不该把它弄丢。所以：
 * - 边写边存，挂载时恢复；
 * - 只有真的发出去之后才清。
 */
const KEY = "flying-free:composer-draft";

export const loadComposerDraft = (): string => {
  try {
    return window.localStorage.getItem(KEY) ?? "";
  } catch {
    // 隐私模式等场景下 localStorage 不可用：退化成"不存草稿"
    return "";
  }
};

/** 空白内容不占地方（也避免把上一个项目的要求带到新项目里）。 */
export const saveComposerDraft = (text: string): void => {
  try {
    if (text.trim() === "") window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, text);
  } catch {
    // 存不了就算了，不影响输入
  }
};

export const clearComposerDraft = (): void => {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // 同上
  }
};
