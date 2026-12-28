import { expect, it } from "vitest";
import type { AdapterImplementation } from "../generated/voyd-adapter.js";
import provider, { parseMarkdown } from "./adapter.js";

const elements = (source: string) =>
  parseMarkdown(source).filter((node) => node.$variant === "Element");

it("counts complete subtrees and permits multiple roots", () => {
  expect(parseMarkdown("> **one** and _two_\n\n---")).toEqual([
    { $variant: "Text", value: "one" },
    { $variant: "Element", tag: "strong", attrs: {}, child_count: 1 },
    { $variant: "Text", value: " and " },
    { $variant: "Text", value: "two" },
    { $variant: "Element", tag: "em", attrs: {}, child_count: 1 },
    { $variant: "Element", tag: "p", attrs: {}, child_count: 3 },
    { $variant: "Element", tag: "blockquote", attrs: {}, child_count: 1 },
    { $variant: "Element", tag: "hr", attrs: {}, child_count: 0 },
  ]);
  expect(parseMarkdown("")).toEqual([]);
});

it("decodes text once and keeps code literal", () => {
  const nodes = parseMarkdown(
    "a &amp; b &copy; `&amp;`\n\n```js extra\na && b < 4\n```",
  );
  const texts = nodes.filter((node) => node.$variant === "Text");
  expect(texts.map((node) => node.value)).toEqual([
    "a & b © ",
    "&amp;",
    "a && b < 4",
  ]);
  expect(nodes.at(-2)).toMatchObject({
    tag: "code",
    attrs: { class: "language-js" },
  });
});

it("allows ordinary navigation and preserves only the label of a blocked link", () => {
  const nodes = elements(
    [
      '[site](https://example.test/?x=1&amp;y=2 "A &amp; B")',
      "[jump](#chapter)",
      "[unsafe](java&#x09;script:alert(1))",
      "[file](file:///tmp)",
      "![label](data:text/html,text)",
      "[![preview](/image)](/article)",
      "![download](/asset)",
    ].join(" "),
  );
  expect(nodes.filter((n) => n.tag === "a").map((n) => n.attrs)).toEqual([
    { href: "https://example.test/?x=1&y=2", title: "A & B" },
    { href: "#chapter" },
    { href: "/article" },
    { href: "/asset" },
  ]);
  expect(nodes.some((n) => n.tag === "img")).toBe(false);
});

it("keeps GFM list structure with typed start and checked values", () => {
  const list = elements("3. [x] done\n\n4. [ ] waiting");
  expect(list.at(-1)).toMatchObject({
    tag: "ol",
    attrs: { start: 3 },
    child_count: 2,
  });
  expect(list.filter((n) => n.tag === "p")).toHaveLength(2);
  expect(
    list.filter((n) => n.tag === "input").map((n) => n.attrs.checked),
  ).toEqual([true, false]);
});

it("preserves escape boundaries, literal image labels and block spacing", () => {
  const text = (source: string) =>
    parseMarkdown(source).flatMap((node) =>
      node.$variant === "Text" ? [node.value] : [],
    );
  expect(text("\\*literal\\*")).toEqual(["*", "literal", "*"]);
  expect(text("\\<script\\>")).toEqual(["<", "script", ">"]);
  expect(text("[escaped\\]](x)")).toEqual(["escaped]"]);
  expect(text("![a **b** &amp; \\[c\\]](/image)")).toEqual(["a **b** & [c]"]);
  expect(text("<div>x</div>\r\n\r\na\rb")).toEqual([
    "<div>x</div>\n\n",
    "a\nb",
  ]);
});

it("bounds input, output, and nested formatting", () => {
  expect(() => parseMarkdown("x".repeat(1_000_001))).toThrow(RangeError);
  expect(() => parseMarkdown("----\n".repeat(50_001))).toThrow(
    new RangeError("Markdown output too large"),
  );
  expect(() => parseMarkdown("> ".repeat(64) + "nested")).toThrow(
    /nesting limit/,
  );
  expect(parseMarkdown("ok")).toHaveLength(2);
});

const frontmatter = "voyd:markdown/frontmatter@1";
const split = provider.implementation[frontmatter]!
  .split_frontmatter as AdapterImplementation[typeof frontmatter]["split_frontmatter"];

it("requires exact opening and closing fences and one YAML mapping", () => {
  for (const [source, code] of [
    ["# Heading", "missing"],
    ["\n---\na: 1\n---", "missing"],
    ["--- \na: 1\n---", "missing"],
    ["---", "unclosed"],
    ["---\na: 1\n ---\n", "unclosed"],
    ["---\n---", "yaml"],
    ["---\n[a, b]\n---", "yaml"],
    ["---\na: [\n---", "yaml"],
    ["---\na: 1\n...\n--- {b: 2}\n---", "yaml"],
    ["---\na: 1\na: 2\n---", "yaml"],
    ["---\na: !custom x\n---", "yaml"],
    ["---\na: &a [*a]\n---", "yaml"],
    ["---\na: *missing\n---", "yaml"],
    ["---\na: .inf\n---", "yaml"],
    ["---\na: 9223372036854775808\n---", "yaml"],
    ["---\na: 1\0b: 2\n---", "yaml"],
  ] as const) {
    expect(split.call({}, source), source).toMatchObject({
      $variant: "Err",
      error: { code },
    });
  }
  expect(split.call({}, "---\na: 1\na: 2\n---")).toMatchObject({
    error: { line: 3, column: 1, message: "Duplicate field name" },
  });
  expect(split.call({}, "---\n{}\n---")).toEqual({
    $variant: "Ok",
    value: { json: "{}", body: "" },
  });
});

it("bounds the document, UTF-8 header bytes and open YAML collections", () => {
  const header = (value: string) => `---\na: ${value}\n---\n`;
  for (const source of [
    header("1") + "😀".repeat(500_000),
    header("é".repeat(32_767)),
    header("[".repeat(32) + "]".repeat(32)),
  ]) {
    expect(split.call({}, source)).toMatchObject({
      $variant: "Err",
      error: { code: "limit" },
    });
  }
  expect(split.call({}, header("é".repeat(32_766))).$variant).toBe("Ok");
});
