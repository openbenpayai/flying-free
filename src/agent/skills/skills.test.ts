import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { loadSkills, parseSkill, templateOf } from "./index.ts";

const SHIPPED_SKILLS_DIR = join(dirname(fileURLToPath(import.meta.url)));

const writeSkill = async (dir: string, id: string, source: string): Promise<void> => {
  await mkdir(join(dir, id), { recursive: true });
  await writeFile(join(dir, id, "SKILL.md"), source, "utf8");
};

const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), "ff-skills-"));

test("parseSkill：frontmatter 之外的字段进 meta，不进正文", () => {
  const skill = parseSkill(
    "---\nname: demo\ndescription: 什么时候读我\ntemplate: true\ntitle: 演示\ncanvas: 9:16\nduration-ms: 6000\n---\n\n正文内容",
    "demo",
  );
  assert.ok(skill);
  assert.equal(skill.name, "demo");
  assert.equal(skill.body, "正文内容");
  assert.equal(skill.meta.title, "演示");
  assert.equal(skill.meta.canvas, "9:16");
  assert.ok(!skill.meta.name && !skill.meta.description, "name / description 不重复进 meta");
});

test("templateOf：只有带齐 title / prompt / canvas 的技能才算模板", () => {
  const full = parseSkill(
    "---\nname: t\ndescription: d\ntemplate: true\ntitle: 标题\nprompt: 提示词\ncanvas: 1:1\n---\n\n正文",
    "t",
  );
  assert.ok(full);
  const info = templateOf(full);
  assert.deepEqual(info, {
    id: "t",
    title: "标题",
    summary: "标题",
    category: "通用",
    icon: "spark",
    prompt: "提示词",
    canvas: "1:1",
    length: "short",
    format: "explainer",
    tags: [],
  });

  // 没标 template / 缺字段：一律不是模板
  const plain = parseSkill("---\nname: p\ndescription: d\n---\n\n正文", "p");
  assert.ok(plain);
  assert.equal(templateOf(plain), undefined);

  const missing = parseSkill("---\nname: m\ndescription: d\ntemplate: true\ntitle: 标题\n---\n\n正文", "m");
  assert.ok(missing);
  assert.equal(templateOf(missing), undefined);
});

test("templateOf：脏字段被规整（未知图标 → spark；非正整数时长 → 丢弃）", () => {
  const skill = parseSkill(
    "---\nname: t\ndescription: d\ntemplate: true\ntitle: 标题\nsummary: 一句话\ncategory: 营销\nicon: rocket\nprompt: 提示词\ncanvas: 16:9\nduration-ms: abc\n---\n\n正文",
    "t",
  );
  assert.ok(skill);
  const info = templateOf(skill);
  assert.ok(info);
  assert.equal(info.icon, "spark");
  assert.equal(info.category, "营销");
  assert.equal(info.summary, "一句话");
  assert.equal(info.durationMs, undefined);
  assert.equal(info.length, "short");
  assert.equal(info.format, "explainer");
  assert.deepEqual(info.tags, []);
});

test("templateOf：domain / format / tags 向下兼容解析，tags 去空去重", () => {
  const skill = parseSkill(
    "---\nname: t\ndescription: d\ntemplate: true\ntitle: 标题\nprompt: 提示词\ncanvas: 16:9\ndomain: research\nformat: dataviz\ntags: 论文, 学术，论文、组会, ,\n---\n\n正文",
    "t",
  );
  assert.ok(skill);
  const info = templateOf(skill);
  assert.ok(info);
  assert.equal(info.domain, "research");
  assert.equal(info.format, "dataviz");
  assert.deepEqual(info.tags, ["论文", "学术", "组会"]);

  // 没写 domain：不凭空造字段；format / tags 给稳定缺省
  const minimal = parseSkill(
    "---\nname: m\ndescription: d\ntemplate: true\ntitle: 标题\nprompt: 提示词\ncanvas: 16:9\ndomain:   \nformat:   \n---\n\n正文",
    "m",
  );
  assert.ok(minimal);
  const basic = templateOf(minimal);
  assert.ok(basic);
  assert.equal(basic.domain, undefined);
  assert.equal(basic.format, "explainer");
});

test("templateOf：length 显式优先，缺省或脏值按建议时长兜底（≥ 15 秒算 long）", () => {
  const make = (extra: string): ReturnType<typeof templateOf> => {
    const skill = parseSkill(
      `---\nname: t\ndescription: d\ntemplate: true\ntitle: 标题\nprompt: 提示词\ncanvas: 16:9\n${extra}---\n\n正文`,
      "t",
    );
    assert.ok(skill);
    return templateOf(skill);
  };

  assert.equal(make("length: long\nduration-ms: 5000\n")?.length, "long", "显式 long 不被时长覆盖");
  assert.equal(make("length: short\nduration-ms: 45000\n")?.length, "short", "显式 short 不被时长覆盖");
  assert.equal(make("duration-ms: 45000\n")?.length, "long", "没写 length 时按 45 秒兜底为 long");
  assert.equal(make("length: medium\nduration-ms: 45000\n")?.length, "long", "非法 length 回退到时长推断");
  assert.equal(make("length: medium\nduration-ms: 9000\n")?.length, "short");
});

test("loadSkills：目录不存在返回空索引（还没有技能不是错误）", async () => {
  const index = await loadSkills(join(await tempDir(), "nope"));
  assert.deepEqual(index.list(), []);
  assert.equal(index.renderIndex(), "");
  assert.deepEqual(index.templates(), []);
  assert.equal(index.get("any"), undefined);
});

test("loadSkills：模板与普通技能同住一个目录，模板进模板库、普通技能不进", async () => {
  const dir = await tempDir();
  await writeSkill(dir, "tpl", "---\nname: tpl\ndescription: d\ntemplate: true\ntitle: 模板\nprompt: p\ncanvas: 4:5\nduration-ms: 5000\n---\n\n正文");
  await writeSkill(dir, "plain", "---\nname: plain\ndescription: 普通技能\n---\n\n正文");
  await writeSkill(dir, "broken", "没有 frontmatter");

  const index = await loadSkills(dir);
  assert.deepEqual(index.list().map((skill) => skill.name), ["plain", "tpl"]);
  assert.match(index.renderIndex(), /- plain：普通技能/);
  assert.match(index.renderIndex(), /- tpl：d/);
  assert.deepEqual(index.templates(), [
    {
      id: "tpl",
      title: "模板",
      summary: "模板",
      category: "通用",
      icon: "spark",
      prompt: "p",
      canvas: "4:5",
      durationMs: 5000,
      length: "short",
      format: "explainer",
      tags: [],
    },
  ]);
});

test("随包模板：每个模板的 id 与目录名一致、画幅合法、必填字段齐全", async () => {
  const index = await loadSkills(SHIPPED_SKILLS_DIR);
  const templates = index.templates();
  assert.ok(templates.length > 0, "应该随包带模板");
  const valid = new Set(["16:9", "9:16", "1:1", "4:5"]);
  for (const template of templates) {
    const skill = index.get(template.id);
    assert.ok(skill, `${template.id} 应该能按 id 取到技能正文`);
    assert.ok(template.title && template.summary && template.prompt, `${template.id} 必填字段齐全`);
    assert.ok(valid.has(template.canvas), `${template.id} 画幅合法：${template.canvas}`);
    // 模型读到的技能索引必须说清"什么时候读我"，否则模型永远不会去读
    assert.ok(skill.description.length >= 10, `${template.id} 的 description 要写清触发时机`);
  }
});

test("随包模板：不按长短视频数量配平；按场景排序、场景内按 id 排，id 不重复", async () => {
  const index = await loadSkills(SHIPPED_SKILLS_DIR);
  const templates = index.templates();
  const shorts = templates.filter((template) => template.length === "short");
  const longs = templates.filter((template) => template.length === "long");
  assert.ok(shorts.length > 0 && longs.length > 0, "两类模板都要有");
  assert.equal(new Set(templates.map((template) => template.id)).size, templates.length, "模板 id 不重复");
  // 场景顺序固定（教学 → 科研 → 数据 → …），同场景内按 id 排
  const rank = (category: string): number => {
    const order = ["教学", "科研", "数据", "商业", "营销", "创意", "生活"];
    const at = order.indexOf(category);
    return at === -1 ? order.length : at;
  };
  for (let i = 1; i < templates.length; i++) {
    const prev = templates[i - 1] as (typeof templates)[number];
    const next = templates[i] as (typeof templates)[number];
    const order = rank(prev.category) - rank(next.category) || prev.category.localeCompare(next.category) || prev.id.localeCompare(next.id);
    assert.ok(order < 0, `${prev.id} 应排在 ${next.id} 之前`);
  }
  assert.ok(
    longs.every((template) => (template.durationMs ?? 0) >= 30_000),
    "长视频模板的建议时长至少 30 秒",
  );
});

test("随包模板：新增 6 个教学 / 科研模板，与原 6 个合成 12 个场景模板", async () => {
  const index = await loadSkills(SHIPPED_SKILLS_DIR);
  const templates = index.templates();
  assert.equal(templates.length, 12);
  const ids = new Set(templates.map((template) => template.id));
  for (const id of ["knowledge-micro-lesson", "math-dynamic-demo", "interactive-quiz", "paper-explainer", "research-data-compare", "academic-report"]) {
    assert.ok(ids.has(id), `${id} 应随包提供`);
  }
  const teaching = templates.filter((template) => template.category === "教学").map((template) => template.id).sort();
  assert.deepEqual(teaching, ["explainer-video", "interactive-quiz", "knowledge-micro-lesson", "math-dynamic-demo"]);
  assert.deepEqual(
    templates.filter((template) => template.category === "科研").map((template) => template.id).sort(),
    ["academic-report", "paper-explainer", "research-data-compare"],
  );
  assert.equal(templates.find((template) => template.id === "paper-explainer")?.domain, "research");
  assert.equal(templates.find((template) => template.id === "math-dynamic-demo")?.domain, "education");
  for (const template of templates) {
    assert.ok(template.category, `${template.id} 有场景分类`);
    assert.ok(template.format, `${template.id} 有表现形式`);
  }
});

test("领域技能：education / research / business 随包提供，但不占首屏模板位", async () => {
  const index = await loadSkills(SHIPPED_SKILLS_DIR);
  for (const name of ["education", "research", "business"]) {
    const skill = index.get(name);
    assert.ok(skill, `${name} 领域技能应随包提供`);
    assert.ok(skill.description.includes("读我"), `${name} 的 description 要写清触发时机`);
    assert.ok(skill.description.length >= 10);
    assert.ok(!index.templates().some((template) => template.id === name), `${name} 不是模板`);
  }
  assert.match(index.renderIndex(), /- education：/);
  assert.match(index.renderIndex(), /- research：/);
  assert.match(index.renderIndex(), /- business：/);
});
