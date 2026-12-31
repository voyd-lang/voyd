import { describe, expect, it } from "vitest";
import { normalizeRenderFrame, normalizeVNode } from "../normalize.js";
import { element, text } from "./fixtures.js";

describe("VX data at the renderer boundary", () => {
  it("coalesces adjacent text across fragments as HTML parsers do", () => {
    const input = element("p", {
      children: [
        text("Hi "),
        { $variant: "Fragment", children: [text("there"), text("")] },
        text("!"),
      ],
    });
    const result = normalizeRenderFrame(input);
    expect(result.root).toEqual(
      element("p", { children: [text("Hi there!")] }),
    );
    expect(input.children[0]).toEqual(text("Hi "));
  });

  it("reports the exact path of a malformed nested value", () => {
    expect(() =>
      normalizeVNode(
        element("section", {
          children: [
            text("ok"),
            element("button", { attrs: { disabled: "false" } }),
          ],
        }),
      ),
    ).toThrow(/root.children\[1\].attrs.disabled/);
    expect(() => normalizeRenderFrame({ version: 2, root: text("x") })).toThrow(
      /version/,
    );
    expect(() => normalizeVNode({ $variant: "Text", value: null })).toThrow(
      /value/,
    );
    expect(() =>
      normalizeVNode(element("p", { children: new Array(1) })),
    ).toThrow(/root.children\[0\]/);
    expect(() =>
      normalizeVNode(element("button", { events: new Array(1) })),
    ).toThrow(/root.events\[0\]/);
  });

  it("rejects duplicate keys even across fragment boundaries", () => {
    const row = element("li", { key: "a" });
    expect(() =>
      normalizeVNode(
        element("ul", {
          children: [row, { $variant: "Fragment", children: [row] }],
        }),
      ),
    ).toThrow(/duplicate key/);
  });

  it("enforces the element's event contract", () => {
    const click = { event: "click" as const, message: 1 };
    expect(() => normalizeVNode(element("input", { events: [click] }))).toThrow(
      /invalid click/,
    );
    expect(() =>
      normalizeVNode(element("button", { events: [click, click] })),
    ).toThrow(/duplicate click/);
    expect(() =>
      normalizeVNode({ ...element("button"), events: [{ event: "click" }] }),
    ).toThrow(/message/);
  });

  it.each([
    element("script"),
    element("iframe"),
    element("a", { attrs: { href: "\nJava\tScript:alert(1)" } }),
    element("a", { attrs: { href: "data:text/html,test" } }),
    element("div", { attrs: { onclick: "alert(1)" } }),
    element("p", { attrs: { id: "invalid\0html" } }),
    element("div", { attrs: { style: "background:url(/track)" } }),
    element("span", { attrs: { style: "color:red;position:fixed" } }),
    element("div", { attrs: { style: "width:var(--hidden)" } }),
    element("img", { attrs: { src: "data:image/svg+xml,invalid" } }),
    element("img", { attrs: { src: "mailto:hello@example.org" } }),
    element("img", { attrs: { loading: "early" } }),
    element("form", {
      children: [element("select", { attrs: { name: "addEventListener" } })],
    }),
    element("form", {
      children: [element("fieldset", { attrs: { id: "removeEventListener" } })],
    }),
    element("input", { attrs: { type: "image" } }),
    element("button", { attrs: { type: "checkbox" } }),
    element("ol", { attrs: { start: 2147483648 } }),
    element("ol", { attrs: { start: "1" } }),
    element("th", { attrs: { align: "bottom" } }),
    element("form", {
      children: [
        element("label", {
          children: [element("input", { attrs: { name: "childNodes" } })],
        }),
      ],
    }),
    element("form", { children: [element("form")] }),
    element("br", { children: [text("no")] }),
    element("textarea", { children: [element("button")] }),
  ])("rejects forged tag, attributes, URL or children (%#)", (input) => {
    expect(() => normalizeVNode(input)).toThrow(TypeError);
  });
});
