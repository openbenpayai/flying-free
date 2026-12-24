/**
 * 渲染性能采集（P0）：只统计耗时与次数，不参与任何渲染决策。
 *
 * 采样值按「每次截图 / 每次 seek」记录，汇总出均值与 P50 / P95 / 最大值。
 * 所有诊断字段都是可选的：旧消费者按不到这些字段也能正常工作，
 * 日常 MCP 摘要也不会因为多采集而变胖（摘要只带总耗时）。
 */

export interface TimingSummary {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  totalMs: number;
}

/** 浏览器生命周期耗时：复用时 launchMs 为 0（启动成本已经摊到第一次获取）。 */
export interface BrowserDiagnostics {
  model: "one-shot" | "shared";
  /** 浏览器进程启动到可连接 */
  launchMs: number;
  /** 创建隔离上下文 / 页面 / 调试会话 */
  contextMs: number;
  /** 导航 + 字体图片就绪 + 冻结虚拟时间与动画 */
  prepareMs: number;
}

export interface FrameDiagnostics {
  frames: number;
  /** 逐帧各阶段累计耗时 */
  seekMs: number;
  advanceMs: number;
  shotMs: number;
  writeMs: number;
  /** 截图耗时分布 */
  shotAvgMs: number;
  shotP50Ms: number;
  shotP95Ms: number;
  shotMaxMs: number;
  /** 截图长尾重试次数（合成器没给新帧、推进虚拟时间后重取） */
  retries: number;
  /** CDP 截图请求等待 / Base64 解码耗时 */
  shotCdpMs?: number;
  shotDecodeMs?: number;
  /** 实际渲染帧率：帧数 / 渲染阶段墙钟秒数 */
  fps: number;
}

export interface ParallelDiagnostics {
  workers: number;
  /** 渲染阶段墙钟耗时（含等待编码器写入） */
  wallMs: number;
  /** 各页面累计工作耗时；并行时会大于墙钟，不能和墙钟相加 */
  pageMs: number;
  /** 为什么没有并行（例如帧数太少 / 并行度不足） */
  serialReason?: string;
  /** 双页失败改走串行时的原因 */
  fallback?: string;
  /** 双页抽检通过的一致性校验帧数 */
  verifiedCheckpoints?: number;
  /** 抽检中字节不同但经容差比较判定为可忽略栅格化差异的帧数 */
  toleratedDiffs?: number;
}

export interface RenderDiagnostics {
  browser?: BrowserDiagnostics;
  frames?: FrameDiagnostics;
  parallel?: ParallelDiagnostics;
}

export interface SheetDiagnostics {
  browser?: BrowserDiagnostics;
  /** 所有自检截图的耗时分布 */
  shots?: TimingSummary;
  retries?: number;
  /** 命中「同一时刻 / 区域 / 质量」复用缓存、没有重复截图的次数 */
  reusedShots?: number;
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** 最近秩百分位：P50 取中位数，P95 取 95% 处的实测值（不插值）。 */
export const percentileOf = (sorted: readonly number[], ratio: number): number => {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? 0;
};

/** 一组耗时采样：只做累加与分位数，不丢弃单个长尾。 */
export class TimingSamples {
  private readonly values: number[] = [];

  add(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) this.values.push(ms);
  }

  get count(): number {
    return this.values.length;
  }

  get totalMs(): number {
    return round(this.values.reduce((sum, value) => sum + value, 0));
  }

  summary(): TimingSummary {
    const sorted = [...this.values].sort((a, b) => a - b);
    const total = sorted.reduce((sum, value) => sum + value, 0);
    return {
      count: sorted.length,
      avgMs: sorted.length === 0 ? 0 : round(total / sorted.length),
      p50Ms: round(percentileOf(sorted, 0.5)),
      p95Ms: round(percentileOf(sorted, 0.95)),
      maxMs: round(sorted.at(-1) ?? 0),
      totalMs: round(total),
    };
  }
}
