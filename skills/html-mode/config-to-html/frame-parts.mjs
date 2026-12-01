// ============================================================
// frame-parts.mjs — 组件共享的帧包裹工具
// 抽出来供 components.mjs 与 components-celestial.mjs 共用。
// ============================================================

export function frameTag(n, dur, trans, extra) {
  return `  <section class="frame${extra || ''}" data-duration="${dur}">
    <!-- frame:${n} duration:${dur} transition:${trans} -->
`;
}
export const frameEnd = `  </section>
`;
