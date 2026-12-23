import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_RATIO,
  DEFAULT_RESOLUTION,
  RATIOS,
  RESOLUTIONS,
  isRatio,
  isResolution,
  parseSpecKey,
  specKeyOf,
  specOf,
  specOfSize,
  specSizeOf,
} from "./specs.ts";

test("规格尺寸表：横屏 / 竖屏 / 方形 / 4:5 各清晰度都落在合法范围内", () => {
  assert.deepEqual(specSizeOf("16:9", "1080p"), { width: 1920, height: 1080 });
  assert.deepEqual(specSizeOf("9:16", "720p"), { width: 720, height: 1280 });
  assert.deepEqual(specSizeOf("9:16", "1080p"), { width: 1080, height: 1920 });
  assert.deepEqual(specSizeOf("16:9", "4k"), { width: 3840, height: 2160 });
  assert.deepEqual(specSizeOf("9:16", "4k"), { width: 2160, height: 3840 });
  assert.deepEqual(specSizeOf("1:1", "2k"), { width: 1440, height: 1440 });
  assert.deepEqual(specSizeOf("4:5", "1080p"), { width: 1080, height: 1350 });
  assert.deepEqual(specSizeOf("4:5", "4k"), { width: 2160, height: 2700 });
  for (const ratio of RATIOS) {
    for (const resolution of RESOLUTIONS) {
      const size = specSizeOf(ratio, resolution);
      assert.ok(size.width <= 3840 && size.height <= 3840, `${ratio} ${resolution} 超范围`);
      assert.ok(size.width >= 320 && size.height >= 320, `${ratio} ${resolution} 过小`);
    }
  }
});

test("规格 key 与标签：可往返解析，重复 key 唯一", () => {
  assert.equal(specKeyOf("16:9", "1080p"), "16x9-1080p");
  assert.equal(specOf("4:5", "2k").label, "4:5 竖版 · 2K");
  assert.equal(DEFAULT_RATIO, "16:9");
  assert.equal(DEFAULT_RESOLUTION, "1080p");
  const keys = new Set<string>();
  for (const ratio of RATIOS) {
    for (const resolution of RESOLUTIONS) {
      const spec = specOf(ratio, resolution);
      keys.add(spec.key);
      assert.deepEqual(parseSpecKey(spec.key), spec);
    }
  }
  assert.equal(keys.size, RATIOS.length * RESOLUTIONS.length);
  assert.equal(parseSpecKey("16x9-8k"), null);
  assert.equal(parseSpecKey("bogus"), null);
  assert.equal(isRatio("21:9"), false);
  assert.equal(isResolution("1440p"), false);
});

test("由实际宽高反查规格：精确匹配才命中", () => {
  assert.equal(specOfSize(1080, 1920)?.key, "9x16-1080p");
  assert.equal(specOfSize(1080, 1350)?.key, "4x5-1080p");
  assert.equal(specOfSize(1000, 1000), null);
  assert.equal(specOfSize(undefined, 1080), null);
});
