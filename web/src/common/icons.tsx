/**
 * 图标：界面用到的内联 SVG 集中到一处（线性、1.8–2 描边、16–18px）。
 * 全部用 `currentColor`，颜色交给 CSS。
 */
import type { JSX, SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "width" | "height"> & { size?: number };

const Svg = ({ size = 16, children, ...rest }: IconProps & { children: JSX.Element | JSX.Element[] }): JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...rest}
  >
    {children}
  </svg>
);

export const IconPanel = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </Svg>
);

export const IconFolder = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
  </Svg>
);

/** 标准齿轮图标（设置入口）；主题在设置里切换，不再另有日月快捷按钮。 */
export const IconSettings = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

export const IconRefresh = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <path d="M20 11a8 8 0 1 0-2.4 5.7M20 4v7h-7" />
  </Svg>
);

export const IconFile = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M14 3v4a1 1 0 0 0 1 1h4" />
    <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
  </Svg>
);

export const IconImage = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <circle cx="8.5" cy="9.5" r="1.6" />
    <path d="m4 17 4.5-4.5 3 3 3-3L20 17" />
  </Svg>
);

export const IconCode = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" />
  </Svg>
);

export const IconVideo = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m10 9 5 3-5 3z" />
  </Svg>
);

export const IconSearch = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Svg>
);

export const IconColumns = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <rect x="3" y="4" width="8" height="16" rx="2" />
    <rect x="13" y="4" width="8" height="16" rx="2" />
  </Svg>
);

export const IconCanvasEmpty = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.6} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 9h18M8 4v5" />
  </Svg>
);

export const IconClose = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} strokeLinecap="round" {...props}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);

export const IconCheck = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2.6} strokeLinecap="round" {...props}>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Svg>
);

/** 放大预览（外框四角）。 */
export const IconExpand = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4" />
  </Svg>
);

export const IconDownload = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} {...props}>
    <path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" />
  </Svg>
);

export const IconPlay = ({ size = 13, ...rest }: IconProps): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...rest}>
    <path d="m8 5 11 7-11 7z" />
  </svg>
);

export const IconPause = ({ size = 13, ...rest }: IconProps): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...rest}>
    <rect x="6" y="5" width="4" height="14" rx="1" />
    <rect x="14" y="5" width="4" height="14" rx="1" />
  </svg>
);

export const IconPrevScene = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <path d="M6 6v12" />
    <path d="M18 6.5 9 12l9 5.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconNextScene = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <path d="M18 6v12" />
    <path d="m6 6.5 9 5.5-9 5.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconLoop = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.8} {...props}>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v2a4 4 0 0 1-4 4H3" />
  </Svg>
);

export const IconVolume = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.8} {...props}>
    <path d="M11 5 6.5 9H3v6h3.5L11 19z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
  </Svg>
);

export const IconMute = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.8} {...props}>
    <path d="M11 5 6.5 9H3v6h3.5L11 19z" />
    <path d="m16 9 5 6M21 9l-5 6" />
  </Svg>
);
