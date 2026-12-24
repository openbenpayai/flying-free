import assert from "node:assert/strict";
import { test } from "node:test";
import { percentileOf, TimingSamples } from "./metrics.ts";

test("percentileOf：最近秩百分位，空数组返回 0", () => {
  assert.equal(percentileOf([], 0.5), 0);
  assert.equal(percentileOf([7], 0.5), 7);
  assert.equal(percentileOf([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentileOf([1, 2, 3, 4, 5], 0.95), 5);
  assert.equal(percentileOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(percentileOf([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.25), 30);
  assert.equal(percentileOf([1, 2, 3], 2), 3);
});

test("TimingSamples：汇总均值 / P50 / P95 / 最大值 / 总和，忽略非法样本", () => {
  const samples = new TimingSamples();
  for (const value of [12, 4, 20, 8, 16, 10, 14, 6]) samples.add(value);
  samples.add(-1);
  samples.add(Number.NaN);
  samples.add(Number.POSITIVE_INFINITY);
  assert.equal(samples.count, 8);
  assert.equal(samples.totalMs, 90);
  const summary = samples.summary();
  assert.equal(summary.count, 8);
  assert.equal(summary.avgMs, 11.25);
  // sorted: 4,6,8,10,12,14,16,20 → P50 取第 4 个（10），P95 取第 8 个（20）
  assert.equal(summary.p50Ms, 10);
  assert.equal(summary.p95Ms, 20);
  assert.equal(summary.maxMs, 20);
  assert.equal(summary.totalMs, 90);

  const empty = new TimingSamples().summary();
  assert.deepEqual(empty, { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, totalMs: 0 });
});

test("TimingSamples：小样本百分位取最后一个并四舍五入到 0.01", () => {
  const samples = new TimingSamples();
  samples.add(3.333);
  samples.add(6.667);
  const summary = samples.summary();
  assert.equal(summary.avgMs, 5);
  assert.equal(summary.p50Ms, 3.33);
  assert.equal(summary.p95Ms, 6.67);
  assert.equal(summary.maxMs, 6.67);
  assert.equal(summary.totalMs, 10);
});
