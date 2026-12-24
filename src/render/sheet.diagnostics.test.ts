import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PageInfo } from "./chrome.ts";
import { previewSheet, type SheetOpen, type SheetPage } from "./sheet.ts";

const project = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "ff-sheet-diag-"));
  await writeFile(join(dir, "page.html"), "<!doctype html>");
  return dir;
};

const ISSUES = [
  {
    code: "clipped_text",
    selector: ".title",
    text: "被裁切标题",
    rect: { left: 100, top: 100, right: 300, bottom: 160, width: 200, height: 60 },
  },
  {
    code: "content_outside_viewport",
    selector: ".lead",
    text: "越界说明",
    rect: { left: 100, top: 100, right: 300, bottom: 160, width: 200, height: 60 },
  },
];

test("自检诊断：截图耗时采样、跨页面浏览器耗时汇总、重试次数与同参数截图复用", async () => {
  const dir = await project();
  let entryScreenshots = 0;
  let sheetScreenshots = 0;
  let entryOpens = 0;
  let sheetOpens = 0;
  const open: SheetOpen = async (url): Promise<SheetPage> => {
    const isSheet = !url.endsWith("/page.html");
    if (isSheet) sheetOpens += 1;
    else entryOpens += 1;
    const base: SheetPage = {
      blockedRequests: [],
      pageErrors: [],
      info: async (): Promise<PageInfo> => ({ animationEndMs: 0, explicitDurationMs: 3000 }),
      seek: async () => undefined,
      advance: async () => undefined,
      screenshot: async () => {
        if (isSheet) {
          sheetScreenshots += 1;
          return Buffer.from(`sheet-${sheetOpens}`);
        }
        entryScreenshots += 1;
        return Buffer.from(`shot-${entryScreenshots}`);
      },
      close: async () => undefined,
      diagnostics: () => ({
        model: "shared",
        launchMs: isSheet ? 0 : 10,
        contextMs: isSheet ? 5 : 4,
        prepareMs: isSheet ? 1 : 3,
        shots: { retries: isSheet ? 1 : 2, cdpMs: 10, decodeMs: 1 },
      }),
    };
    if (!isSheet) {
      base.evaluate = async <T>() => ISSUES as T;
    }
    return base;
  };

  const result = await previewSheet({
    projectDir: dir,
    frames: 1,
    include: { detailCrops: true },
    includeCover: false,
    open,
  });

  assert.equal(entryOpens, 1);
  assert.equal(sheetOpens, 1);
  assert.equal(result.detailCrops?.length, 2);
  // 相同时间 + 相同区域 + 相同质量 → 第二次局部截图命中复用缓存
  assert.equal(entryScreenshots, 2, "作品页只截了帧图 1 次 + 局部图 1 次");
  assert.equal(sheetScreenshots, 1, "拼图页截 1 次");
  assert.ok(result.detailCrops?.[0]?.image.equals(result.detailCrops?.[1]?.image ?? Buffer.alloc(0)));

  const diagnostics = result.timings?.diagnostics;
  assert.ok(diagnostics, "timings.diagnostics 必须存在");
  assert.equal(diagnostics.shots?.count, 3, "采样覆盖作品截图 + 局部截图 + 拼图页截图（实际截图 3 次）");
  assert.ok((diagnostics.shots?.p50Ms ?? -1) >= 0);
  assert.equal(diagnostics.reusedShots, 1);
  assert.equal(diagnostics.retries, 3, "入口页 2 次 + 拼图页 1 次重试");
  assert.deepEqual(diagnostics.browser, {
    model: "shared",
    launchMs: 10,
    contextMs: 9,
    prepareMs: 4,
  });
});

test("自检诊断：测试替身不给 diagnostics 时仍记录截图采样，不伪造浏览器数据", async () => {
  const dir = await project();
  const open: SheetOpen = async (url): Promise<SheetPage> => ({
    blockedRequests: [],
    pageErrors: [],
    info: async (): Promise<PageInfo> => ({ animationEndMs: 0, explicitDurationMs: 3000 }),
    seek: async () => undefined,
    advance: async () => undefined,
    screenshot: async () => Buffer.from(url.endsWith("/page.html") ? "shot" : "sheet"),
    close: async () => undefined,
  });
  const result = await previewSheet({ projectDir: dir, frames: 2, open });
  const diagnostics = result.timings?.diagnostics;
  assert.ok(diagnostics);
  assert.equal(diagnostics.browser, undefined);
  assert.equal(diagnostics.retries, 0);
  assert.equal(diagnostics.reusedShots, 0);
  assert.ok((diagnostics.shots?.count ?? 0) >= 4, "2 帧作品截图 + 封面 + 拼图页");
});
