import { expect, it } from "vitest";
import { parseMarkdown } from "./adapter.js";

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

it("bounds input, output, and nested formatting", () => {
  expect(() => parseMarkdown("x".repeat(1_000_001))).toThrow(/input too long/);
  expect(() => parseMarkdown("----\n".repeat(50_001))).toThrow(
    /output too large/,
  );
  expect(() => parseMarkdown("> ".repeat(64) + "nested")).toThrow(
    /nesting limit/,
  );
});
