import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  BRAND_TEXT,
  FlyingFreeTitle,
  SCRAMBLE_CHARS,
  VERSION_SHOWN_MS,
  brandVersionText,
  scrambleFrame,
  scrambleFrameCount,
} = await jiti.import("./FlyingFreeTitle.tsx");
const { SIDEBAR_MIN_WIDTH } = await jiti.import("@/lib/panel-layout.ts");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry.ts");

const css = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

/** A rule's declarations (its first rule for the selector). */
function rule(selector) {
  const start = css.indexOf(`\n${selector} {`);
  assert.notEqual(start, -1, `${selector} not found`);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
}

/** A fixed sequence for Math.random's place. */
function sequence(...values) {
  let index = 0;
  return () => values[index++ % values.length];
}

test("the versions read as the old brand showed them: flying-free's, a p, pi's", () => {
  assert.equal(brandVersionText("0.11.0", "1.1.0"), "0.11.0p1.1.0");
  assert.equal(brandVersionText(undefined, undefined), "0.0.0p0.0.0");
  assert.equal(BRAND_TEXT, "flying-free");
  assert.equal(VERSION_SHOWN_MS, 3000);
});

test("the scramble keeps the length and the spaces and settles left to right", () => {
  const target = "flying-free";
  const total = scrambleFrameCount(target);
  assert.equal(total, target.length * 4);
  // The first frame: nothing settled, every character from the set. The target
  // has no space, so every character is scrambled at frame 0.
  const first = scrambleFrame(target, 0, sequence(0, 0.5, 0.99));
  assert.equal(first.length, target.length);
  for (const char of first) assert.ok(SCRAMBLE_CHARS.includes(char), `${char} is a scramble character`);
  const pick = (value) => SCRAMBLE_CHARS[Math.floor(value * SCRAMBLE_CHARS.length)];
  assert.equal(first, [...target].map((_, index) => pick([0, 0.5, 0.99][index % 3])).join(""));
  // Halfway, the first half is final.
  const settled = Math.floor((total / 2 / total) * target.length);
  assert.equal(
    scrambleFrame(target, total / 2, () => 0),
    target.slice(0, settled) + "A".repeat(target.length - settled),
  );
  // From the last frame on, the text itself; every frame before has its length.
  assert.equal(scrambleFrame(target, total), target);
  assert.equal(scrambleFrame(target, total + 5), target);
  for (let frame = 0; frame < total; frame++) assert.equal(scrambleFrame(target, frame).length, target.length);
  const versions = brandVersionText("0.11.0", "1.1.0");
  assert.equal(scrambleFrameCount(versions), versions.length * 4);
});

test("the brand is a button named for what its click shows, with the brand's text", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(FlyingFreeTitle)));
  const app = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
  const pi = process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0";
  assert.equal(html, `<button type="button" class="sidebar-brand" aria-label="flying-free, versions: web ${app}, pi ${pi}">flying-free</button>`);
  assert.doesNotMatch(html, /style=/, "no inline styles: its look is app/sidebar.css's");
  // In every language, with the visible name in it.
  for (const locale of ["en", "zh-CN", "zh-TW"]) {
    const label = getLocalePlugin(locale).messages["sidebar.brandLabel"];
    assert.ok(label?.startsWith("flying-free"), `${locale}: ${label}`);
    assert.match(label, /\{app\}[\s\S]*\{pi\}/);
  }
});

test("the brand's text sits in the chevron column and is never cut at the sidebar's minimum", async () => {
  const brand = rule(".sidebar-brand");
  // Its text in the chevron column: the tree's 6px inset and a toggle's 5px.
  const [marginLeft] = brand.match(/margin: 0 0 0 (\d+)px;/).slice(1).map(Number);
  const [paddingLeft] = brand.match(/padding: \d+px (\d+)px;/).slice(1).map(Number);
  assert.equal(marginLeft + paddingLeft, 6 + 5);

  // At the sidebar's minimum (its line off), beside New's + and the search
  // (36px cells each), the wider "flying-free" brand takes the 11px of
  // data-fit 2 (at 15px it would not fit), and the versions fit there too.
  assert.match(brand, /(?:^|\s)font-family: var\(--font-mono\);/);
  assert.match(brand, /(?:^|\s)font-size: 15px;/);
  assert.match(css, /\.sidebar-header\[data-fit="2"\] \.sidebar-brand \{\s*font-size: 11px;\s*\}/);
  const room = SIDEBAR_MIN_WIDTH - 1 - 36 - 36;
  const box = (text, fontSize) => marginLeft + 2 * paddingLeft + text.length * 0.6 * fontSize;
  assert.ok(box(BRAND_TEXT, 11) <= room, "the brand at 11px");
  const piPackage = JSON.parse(await readFile(new URL("../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url), "utf8"));
  // Today's versions, with room for a longer one.
  const versions = brandVersionText(packageJson.version, piPackage.version);
  assert.ok(box(versions, 11) <= room, `${versions} at 11px`);
  assert.ok(box(`${versions}0`, 11) <= room, "and a digit more");
});
