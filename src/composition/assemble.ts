/**
 * 多场景工程 → 单页 `page.html` 组装器。
 *
 * 输入：`composition.json` + `scenes/*.html` + 统一时间轴（旁白 / 音乐 / 音效 / 字幕）。
 * 输出：一个自包含协议的 `page.html`：
 * - 每幕一个 `<section class="ff-scene">`，CSS 按 scene 作用域隔离；
 * - 页面级 `window.__ff.seek(ms)` 按全局时间切幕、按局部时间驱动 CSS 动画与场景钩子；
 * - 字幕 overlay、音轨元数据与 `window.__ff.scenes` 都来自同一份时间轴。
 *
 * 场景源码可以使用完整 HTML 或片段；片段里的相对素材路径按项目根目录书写（`assets/...`）。
 * 需要自定义逐帧定位时，在场景脚本里设置 `window.__ffSceneRoot.__ffSeek = (localMs, durationMs) => {}`。
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { atomicWriteFile } from "../shared/fs.ts";
import { PAGE_FILE } from "../artifacts.ts";
import { readComposition, type Composition } from "./composition.ts";
import { buildTimeline, type Timeline, type TimelineConflict, type TimelineScene } from "./timeline.ts";
import { calculateProjectFingerprint } from "../project/fingerprint.ts";
import { FF_RUNTIME_SCRIPT } from "./runtime.ts";

export interface AssembleResult {
  ok: boolean;
  page: string | null;
  title?: string;
  durationMs: number;
  scenes: TimelineScene[];
  conflicts: TimelineConflict[];
  warnings: string[];
  fingerprint?: string;
}

/** 作品级公共资源：AI 在创作之初为当前作品建立，组装时自动内联，不需每幕重复声明。 */
export interface SharedResources {
  /** shared/theme.css：作品级 CSS 变量、字体、公共类（不按场景作用域化） */
  themeCss?: string;
  /** shared/motion.js：作品级公共 JS / 缓动函数（在场景脚本之前执行） */
  motionJs?: string;
  /** shared/symbols.svg：作品级 SVG symbol 定义，可被各幕 <use href="#id" /> 引用 */
  symbolsSvg?: string;
}

export const SHARED_THEME_FILE = "shared/theme.css";
export const SHARED_MOTION_FILE = "shared/motion.js";
export const SHARED_SYMBOLS_FILE = "shared/symbols.svg";

const readOptionalText = async (projectDir: string, relativePath: string): Promise<string | undefined> => {
  const file = join(projectDir, relativePath);
  if (!existsSync(file)) return undefined;
  try {
    const text = await readFile(file, "utf8");
    return text.trim() === "" ? undefined : text;
  } catch {
    return undefined;
  }
};

export const readSharedResources = async (projectDir: string): Promise<SharedResources> => {
  const [themeCss, motionJs, symbolsSvg] = await Promise.all([
    readOptionalText(projectDir, SHARED_THEME_FILE),
    readOptionalText(projectDir, SHARED_MOTION_FILE),
    readOptionalText(projectDir, SHARED_SYMBOLS_FILE),
  ]);
  return {
    ...(themeCss === undefined ? {} : { themeCss }),
    ...(motionJs === undefined ? {} : { motionJs }),
    ...(symbolsSvg === undefined ? {} : { symbolsSvg }),
  };
};

/** symbols.svg 可以只写 <symbol>/<defs>，也可以带外层 <svg>：统一去掉外层壳再放进隐藏容器。 */
const symbolsInner = (svg: string): string => {
  const trimmed = svg.trim();
  const matched = trimmed.match(/^<svg\b[^>]*>([\s\S]*)<\/svg>\s*$/i);
  return (matched ? (matched[1] as string) : trimmed).trim();
};

type HtmlNode = DefaultTreeAdapterMap["node"];

export const parseSceneHtml = (raw: string): { body: string; styles: string[]; scripts: string[] } => {
  const document = parse(raw, { sourceCodeLocationInfo: true });
  const styles: string[] = [];
  const scripts: string[] = [];
  const removed: Array<{ start: number; end: number }> = [];
  let explicitBody: { start: number; end: number } | undefined;

  const visit = (node: HtmlNode): void => {
    if (node.nodeName === "#text" || node.nodeName === "#comment" || node.nodeName === "#documentType") return;
    if (node.nodeName === "template" || node.nodeName === "#document-fragment") return;
    if (node.nodeName === "body") {
      const location = node.sourceCodeLocation;
      if (location?.startTag) {
        explicitBody = {
          start: location.startTag.endOffset,
          end: location.endTag?.startOffset ?? location.endOffset ?? raw.length,
        };
      }
    }
    if (node.nodeName === "style" || node.nodeName === "script") {
      const location = node.sourceCodeLocation;
      if (
        node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
        !location?.startTag ||
        !location.endTag ||
        (node.nodeName === "script" && node.attrs.some((attr) => attr.name === "src"))
      ) {
        return;
      }
      const body = raw.slice(location.startTag.endOffset, location.endTag.startOffset);
      (node.nodeName === "style" ? styles : scripts).push(body);
      removed.push({ start: location.startOffset, end: location.endOffset });
      return;
    }
    if ("childNodes" in node) {
      for (const child of node.childNodes) visit(child);
    }
  };

  for (const child of document.childNodes) visit(child);
  const bodyRange = explicitBody ?? { start: 0, end: raw.length };
  const bodyRemovals = removed
    .filter((range) => range.start >= bodyRange.start && range.end <= bodyRange.end)
    .sort((left, right) => right.start - left.start);
  let body = raw.slice(bodyRange.start, bodyRange.end);
  for (const range of bodyRemovals) {
    const start = range.start - bodyRange.start;
    const end = range.end - bodyRange.start;
    body = `${body.slice(0, start)}${body.slice(end)}`;
  }
  return { body, styles, scripts };
};

const rewriteSceneAssetPaths = (html: string): string =>
  html
    .replace(/(\b(?:src|href|poster)\s*=\s*["'])\.\.\//gi, "$1")
    .replace(/url\(\s*(["']?)\.\.\//gi, "url($1");

const escapeHtmlAttr = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const escapeScriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

const KEYFRAMES = /@(?:-webkit-)?keyframes\s+([A-Za-z_][\w-]*)/g;

const splitTopLevel = (value: string, separator: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] as string;
    if (quote) {
      if (char === quote && value[index - 1] !== "\\") quote = "";
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (char === separator && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
};

const scopeSelector = (selector: string, scope: string): string => {
  const trimmed = selector.trim();
  if (!trimmed) return trimmed;
  if (/^(?:html|body|:root)$/i.test(trimmed)) return scope;
  if (trimmed.startsWith(scope)) return trimmed;
  return `${scope} ${trimmed}`;
};

/** 轻量 CSS 作用域化：支持普通规则、选择器列表与一层 @media/@supports 嵌套。 */
export const scopeSceneCss = (css: string, sceneId: string): string => {
  const scope = `#ff-scene-${sceneId}`;
  const names = new Map<string, string>();
  css.replace(KEYFRAMES, (_match, name: string) => {
    names.set(name, `ff-${sceneId}-${name}`);
    return _match;
  });
  let renamed = css;
  for (const [from, to] of names) {
    renamed = renamed
      .replace(new RegExp(`(@(?:-webkit-)?keyframes\\s+)${from}\\b`, "g"), `$1${to}`)
      .replace(new RegExp(`(animation(?:-name)?\\s*:[^;{}]*\\b)${from}\\b`, "g"), `$1${to}`);
  }
  const walk = (input: string): string => {
    let output = "";
    let cursor = 0;
    while (cursor < input.length) {
      const open = input.indexOf("{", cursor);
      if (open < 0) {
        output += input.slice(cursor);
        break;
      }
      const prelude = input.slice(cursor, open).trim();
      // 找到匹配的右括号（支持嵌套）
      let depth = 1;
      let index = open + 1;
      while (index < input.length && depth > 0) {
        if (input[index] === "{") depth += 1;
        else if (input[index] === "}") depth -= 1;
        index += 1;
      }
      const inner = input.slice(open + 1, index - 1);
      if (prelude.startsWith("@")) {
        if (/^@(?:-webkit-)?keyframes/i.test(prelude) || /^@(?:font-face|import|charset|property)/i.test(prelude)) {
          output += `${input.slice(cursor, open)}{${inner}}`;
        } else {
          output += `${input.slice(cursor, open)}{${walk(inner)}}`;
        }
      } else {
        const scoped = splitTopLevel(prelude, ",")
          .map((item) => scopeSelector(item, scope))
          .join(", ");
        output += `${scoped} {${inner}}`;
      }
      cursor = index;
    }
    return output;
  };
  return walk(renamed);
};

const SEEK_SCRIPT = `(function () {
  var meta = window.__ff.meta;
  var scenes = window.__ff.scenes || [];
  var captions = window.__ff.captions || [];
  var nodes = scenes.map(function (scene) { return document.getElementById("ff-scene-" + scene.id); });
  var captionBox = document.getElementById("ff-captions");
  var captionText = document.getElementById("ff-captions-text");
  var activeIndex = -1;
  function ownAnimations(root) {
    var list = document.getAnimations ? document.getAnimations() : [];
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      var target = list[i].effect && list[i].effect.target;
      if (target && (target === root || (root && root.contains(target)))) out.push(list[i]);
    }
    return out;
  }
  function seek(ms) {
    var time = Math.max(0, Math.min(ms, meta.durationMs));
    var index = 0;
    for (var i = 0; i < scenes.length; i += 1) {
      if (time >= scenes[i].startMs && (time < scenes[i].endMs || i === scenes.length - 1)) { index = i; break; }
    }
    if (activeIndex !== index) {
      activeIndex = index;
      for (var n = 0; n < nodes.length; n += 1) {
        var node = nodes[n];
        if (!node) continue;
        if (n === index) node.removeAttribute("hidden");
        else node.setAttribute("hidden", "");
      }
    }
    var scene = scenes[index];
    var node = nodes[index];
    var localMs = scene ? Math.max(0, time - scene.startMs) : time;
    if (node) {
      var own = ownAnimations(node);
      for (var a = 0; a < own.length; a += 1) {
        try { own[a].pause(); own[a].currentTime = localMs; } catch (error) {}
      }
      if (typeof node.__ffSeek === "function") {
        try { node.__ffSeek(localMs, scene ? scene.endMs - scene.startMs : meta.durationMs); } catch (error) {}
      }
    }
    if (captionBox && captionText) {
      var text = "";
      for (var c = 0; c < captions.length; c += 1) {
        if (time >= captions[c].startMs && time < captions[c].endMs) { text = captions[c].text; break; }
      }
      captionText.textContent = text;
      if (text) captionBox.removeAttribute("hidden");
      else captionBox.setAttribute("hidden", "");
    }
    void document.documentElement.offsetHeight;
  }
  window.__ff.seek = seek;
  window.__ff.renderAt = seek;
  window.__ff.reset = function () { activeIndex = -1; seek(0); };
  seek(0);
})();`;

/**
 * 字幕默认排版。
 *
 * 这里踩过一个坑：`left: 50%` + `transform: translateX(-50%)` 做居中的时候，绝对定位元素的
 * 收缩宽度上限是「包含块宽度 − left」，也就是只剩 50%，于是 `max-width: 82%` 从来没生效过，
 * 一句 20 多字的旁白会在还剩两个字的地方被挤成两行（末行孤字）。
 *
 * 改成 `left: 0; right: 0; margin-inline: auto; width: max-content`：宽度按内容收缩、
 * 由 `max-width` 真正兜住上限，居中由左右外边距完成，不需要负向位移。
 * `text-wrap: balance` 让必须换行时两行长度接近，不再出现末行一两个字。
 */
const CAPTION_STYLE = `
#ff-captions {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 6%;
  margin-inline: auto;
  width: max-content;
  max-width: 86%;
  box-sizing: border-box;
  padding: 0.45em 0.9em;
  border-radius: 0.35em;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-family: "PingFang SC", "Source Han Sans SC", "Noto Sans SC", system-ui, sans-serif;
  font-size: clamp(18px, 2.6vw, 46px);
  line-height: 1.4;
  text-align: center;
  text-wrap: balance;
  z-index: 2147483000;
  pointer-events: none;
  white-space: pre-wrap;
}
#ff-captions[hidden] { display: none !important; }
`;

const BASE_STYLE = `
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
.ff-scene { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; }
.ff-scene[hidden] { display: none !important; }
`;

export const assemblePageHtml = (
  composition: Composition,
  timeline: Timeline,
  sceneSources: Map<string, string>,
  options: { shared?: SharedResources } = {},
): string => {
  const title = composition.title ?? "flying-free";
  const shared = options.shared ?? {};
  const sceneCss: string[] = [];
  const sceneSections: string[] = [];
  const sceneScripts: string[] = [];
  for (const scene of timeline.scenes) {
    const raw = sceneSources.get(scene.id) ?? "";
    const parsed = parseSceneHtml(raw);
    sceneCss.push(`/* scene: ${scene.id} */\n${scopeSceneCss(parsed.styles.join("\n"), scene.id)}`);
    sceneSections.push(
      `<section class="ff-scene" id="ff-scene-${scene.id}" data-scene-id="${escapeHtmlAttr(scene.id)}" data-scene-name="${escapeHtmlAttr(scene.name)}" data-start-ms="${scene.startMs}" data-end-ms="${scene.endMs}" data-duration-ms="${scene.localDurationMs}"${scene === timeline.scenes[0] ? "" : " hidden"}>${rewriteSceneAssetPaths(parsed.body)}</section>`,
    );
    for (const script of parsed.scripts) {
      sceneScripts.push(
        `(function(){var root=document.getElementById("ff-scene-${scene.id}");window.__ffSceneRoot=root;try{\n${script}\n}catch(error){if(window.console)console.error("[ff-scene ${scene.id}]",error);}finally{window.__ffSceneRoot=null;}})();`,
      );
    }
  }

  const scenesMeta = timeline.scenes.map((scene) => ({
    id: scene.id,
    name: scene.name,
    startMs: scene.startMs,
    endMs: scene.endMs,
    previewAtMs: scene.previewAtMs,
  }));
  const audio = {
    voice: timeline.voice.map((item) => ({
      id: item.id,
      sceneId: item.sceneId,
      path: item.path,
      startMs: item.startMs,
      durationMs: item.durationMs,
    })),
    ...(timeline.music === undefined
      ? {}
      : {
          music: {
            path: timeline.music.path,
            gainDb: timeline.music.gainDb,
            duckDb: timeline.music.duckDb,
            fadeInMs: timeline.music.fadeInMs,
            fadeOutMs: timeline.music.fadeOutMs,
          },
        }),
    ...(timeline.sounds.length === 0
      ? {}
      : {
          sounds: timeline.sounds.map((item) => ({
            id: item.id,
            path: item.path,
            startMs: item.startMs,
            gainDb: item.gainDb,
            fadeInMs: item.fadeInMs,
            fadeOutMs: item.fadeOutMs,
            ...(item.durationMs === undefined ? {} : { durationMs: item.durationMs }),
            ...(item.sceneId === undefined ? {} : { sceneId: item.sceneId }),
          })),
        }),
  };

  const themeCss = shared.themeCss === undefined ? "" : `/* shared/theme.css */\n${shared.themeCss}\n`;
  const motionBlock =
    shared.motionJs === undefined ? "" : `<script>\n${shared.motionJs}\n</script>\n`;
  const symbols = shared.symbolsSvg === undefined ? "" : symbolsInner(shared.symbolsSvg);
  const symbolsBlock =
    symbols === ""
      ? ""
      : `<svg aria-hidden="true" focusable="false" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden">\n${symbols}\n</svg>\n`;

  return `<!doctype html>
<html lang="zh-CN" data-duration-ms="${timeline.durationMs}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlAttr(title)}</title>
<style>
${BASE_STYLE}
${themeCss}${sceneCss.join("\n")}
${CAPTION_STYLE}
</style>
</head>
<body>
${symbolsBlock}${sceneSections.join("\n")}
<div id="ff-captions" hidden><span id="ff-captions-text"></span></div>
<script>
window.__ff = {
  mode: "timeline",
  meta: {
    durationMs: ${timeline.durationMs},
    fps: 30,
    audio: ${escapeScriptJson(audio)},
    composition: ${escapeScriptJson({ version: composition.version, durationMode: composition.durationMode })}
  }
};
window.__ff.scenes = ${escapeScriptJson(scenesMeta)};
window.__ff.captions = ${escapeScriptJson(timeline.captions)};
</script>
<script>
${FF_RUNTIME_SCRIPT}
</script>
${motionBlock}${sceneScripts.map((script) => `<script>\n${script}\n</script>`).join("\n")}
<script>
${SEEK_SCRIPT}
</script>
</body>
</html>
`;
};

export interface AssembleOptions {
  /** 默认写入 page.html；false 时只校验与生成，不落盘。 */
  write?: boolean;
}

export const assembleComposition = async (
  projectDir: string,
  options: AssembleOptions = {},
): Promise<AssembleResult> => {
  const composition = await readComposition(projectDir);
  if (!composition) {
    return {
      ok: false,
      page: null,
      durationMs: 0,
      scenes: [],
      conflicts: [{ code: "no_scenes", message: "项目里没有 composition.json；先用 manage_scenes 建场景工程" }],
      warnings: [],
    };
  }
  const timeline = await buildTimeline(projectDir, composition);
  const conflicts: TimelineConflict[] = [...timeline.conflicts];
  const warnings: string[] = [];
  const sources = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const scene of timeline.scenes) {
    if (usedIds.has(scene.id)) {
      conflicts.push({ code: "duplicate_scene_id", message: `场景 id 重复：${scene.id}`, sceneId: scene.id });
      continue;
    }
    usedIds.add(scene.id);
    const file = join(projectDir, scene.source);
    if (!existsSync(file)) {
      conflicts.push({
        code: "missing_scene_source",
        sceneId: scene.id,
        message: `场景「${scene.name}」的源码不存在：${scene.source}`,
      });
      continue;
    }
    sources.set(scene.id, await readFile(file, "utf8"));
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      page: null,
      ...(composition.title === undefined ? {} : { title: composition.title }),
      durationMs: timeline.durationMs,
      scenes: timeline.scenes,
      conflicts,
      warnings,
    };
  }
  const shared = await readSharedResources(projectDir);
  const html = assemblePageHtml(composition, timeline, sources, { shared });
  if (options.write !== false) {
    await atomicWriteFile(join(projectDir, PAGE_FILE), html);
  }
  const fingerprint = options.write === false ? undefined : (await calculateProjectFingerprint(projectDir)).fingerprint;
  return {
    ok: true,
    page: options.write === false ? null : PAGE_FILE,
    ...(composition.title === undefined ? {} : { title: composition.title }),
    durationMs: timeline.durationMs,
    scenes: timeline.scenes,
    conflicts: [],
    warnings,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  };
};
