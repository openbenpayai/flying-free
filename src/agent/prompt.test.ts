import assert from "node:assert/strict";
import { test } from "node:test";
import { buildStablePrefix, renderProjectState } from "./prompt.ts";

test("稳定前缀：页面契约写清楚画幅、时长、自包含、声音与自检", () => {
  const prompt = buildStablePrefix();
  assert.match(prompt, /## 页面契约/);
  assert.match(prompt, /16:9/);
  assert.match(prompt, /1280×720/);
  assert.match(prompt, /1920×1080/);
  assert.match(prompt, /data-duration-ms/);
  assert.match(prompt, /不要引外网/);
  assert.match(prompt, /window\.__ff/);
  assert.match(prompt, /preview_sheet/);
  // 契约是给"写页面"用的，不该改动原有的设计规范
  assert.match(prompt, /## 设计规范/);
  assert.match(prompt, /画面必须是时间的纯函数/);
});

test("稳定前缀：没有技能时说「暂无」，有技能时列索引（索引由 frontmatter 生成，不手写）", () => {
  assert.match(buildStablePrefix(), /可用技能：暂无。/);
  const withSkills = buildStablePrefix({ skills: [{ name: "page-basics", description: "写页面前先读我" }] });
  assert.match(withSkills, /- page-basics：写页面前先读我/);
  assert.ok(!withSkills.includes("可用技能：暂无。"));
  // 两层技能：领域规范与表现 / 模板组合使用
  assert.match(withSkills, /领域技能/);
  assert.match(withSkills, /模板技能/);
});

test("renderProjectState：只渲染给了的字段", () => {
  const text = renderProjectState({ stage: "generate", currentVersion: "v1", files: ["page.html"] });
  assert.match(text, /^<project_state>\nstage: generate/);
  assert.match(text, /currentVersion: v1/);
  assert.match(text, / {2}- page\.html/);
  assert.ok(!text.includes("artifacts:"));
});

test("renderProjectState：选了模板 / 定了画幅时，告诉模型先读模板、按画幅出页", () => {
  const text = renderProjectState({ stage: "generate", template: "event-invite", canvas: "1:1" });
  assert.match(text, /template: event-invite/);
  assert.match(text, /read_skill\("event-invite"\)/);
  assert.match(text, /领域技能/);
  assert.match(text, /canvas: 1:1/);
  assert.match(text, /window\.__ff\.meta/);

  // 没选模板 / 没定画幅：一个字都不提（免得模型去读不存在的模板）
  const plain = renderProjectState({ stage: "generate" });
  assert.ok(!plain.includes("template:"));
  assert.ok(!plain.includes("canvas:"));
});
