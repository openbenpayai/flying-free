/**
 * 图标：原型里的内联 SVG 集中到一处（线性、1.8–2 描边、16–18px）。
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

export const IconSpark = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} {...props}>
    <path d="m12 3 1.9 6.1L20 11l-6.1 1.9L12 19l-1.9-6.1L4 11l6.1-1.9z" />
  </Svg>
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

export const IconFolderStar = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
    <path d="m12 10.5.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
  </Svg>
);

export const IconSettings = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="3.2" />
    <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
  </Svg>
);

export const IconMoon = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
  </Svg>
);

export const IconPlus = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2.2} strokeLinecap="round" {...props}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const IconRefresh = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <path d="M20 11a8 8 0 1 0-2.4 5.7M20 4v7h-7" />
  </Svg>
);

export const IconPencil = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
  </Svg>
);

export const IconArchive = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <rect x="3" y="4" width="18" height="4" rx="1" />
    <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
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

export const IconCpu = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <rect x="5" y="5" width="14" height="14" rx="3" />
    <rect x="9" y="9" width="6" height="6" rx="1" />
    <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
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

export const IconCanvas = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.9} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 9h18" />
  </Svg>
);

export const IconCanvasEmpty = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={1.6} {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 9h18M8 4v5" />
  </Svg>
);

export const IconChevronRight = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} strokeLinecap="round" {...props}>
    <path d="m9 6 6 6-6 6" />
  </Svg>
);

export const IconChevronDown = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} strokeLinecap="round" {...props}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const IconChevronUp = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={2} strokeLinecap="round" {...props}>
    <path d="m18 15-6-6-6 6" />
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

export const IconStepCheck = (props: IconProps): JSX.Element => (
  <Svg strokeWidth={3} strokeLinecap="round" {...props}>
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

export const IconStop = ({ size = 13, ...rest }: IconProps): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...rest}>
    <rect x="7" y="7" width="10" height="10" rx="1.5" />
  </svg>
);

/* ───────── 设置分区图标 ───────── */

export const IconSliders = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M20 7h-9M14 17H5" />
    <circle cx="7" cy="7" r="3" />
    <circle cx="17" cy="17" r="3" />
  </Svg>
);

export const IconChip = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <rect x="9" y="9" width="6" height="6" />
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" />
  </Svg>
);

export const IconBot = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <rect x="5" y="7" width="14" height="11" rx="2" />
    <path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
  </Svg>
);

export const IconPlug = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M9 7V2M15 7V2M6 13V8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v5a6 6 0 0 1-12 0ZM12 19v3" />
  </Svg>
);

export const IconKey = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <circle cx="7.5" cy="15.5" r="3.5" />
    <path d="M10 13 20 3M17 6l2.5 2.5M14.5 8.5 17 11" />
  </Svg>
);

/** 附件（输入台的回形针）。 */
export const IconPaperclip = (props: IconProps): JSX.Element => (
  <Svg {...props}>
    <path d="M21 11.5 12.5 20a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10.5 18a2 2 0 0 1-3-3l7.5-7.5" />
  </Svg>
);

/** 建议 chip 的四个图标（原型 `iconSvg`）。 */
export const suggestionIcon = (name: "spark" | "image" | "play" | "code", size = 15): JSX.Element => {
  switch (name) {
    case "spark":
      return <IconSpark size={size} />;
    case "image":
      return <IconImage size={size} />;
    case "play":
      return <IconPlay size={size} />;
    case "code":
      return <IconCode size={size} />;
  }
};
