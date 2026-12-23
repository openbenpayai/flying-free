/**
 * 14 套主题的名字与明暗归类（色板本身在 `styles/tokens.css`）。
 *
 * 创作台的**业务数据**（项目、资料、选稿、文件、模型、密钥）一律走后端接口，
 * 这里只留纯界面常量。
 */
export interface ThemeOption {
  id: string;
  name: string;
  scheme: "light" | "dark" | null;
}

export const THEMES: ThemeOption[] = [
  { id: "auto", name: "跟随系统", scheme: null },
  { id: "light", name: "浅色", scheme: "light" },
  { id: "mist", name: "雾青", scheme: "light" },
  { id: "lilac", name: "丁香", scheme: "light" },
  { id: "sand", name: "暖沙", scheme: "light" },
  { id: "rose", name: "蔷薇", scheme: "light" },
  { id: "dark", name: "深色", scheme: "dark" },
  { id: "pine", name: "松夜", scheme: "dark" },
  { id: "dusk", name: "暮紫", scheme: "dark" },
  { id: "ember", name: "余烬", scheme: "dark" },
  { id: "slate", name: "岩蓝", scheme: "dark" },
  { id: "contrast-light", name: "高对比浅色", scheme: "light" },
  { id: "contrast-dark", name: "高对比深色", scheme: "dark" },
  { id: "zenburn", name: "Zenburn", scheme: "dark" },
];
