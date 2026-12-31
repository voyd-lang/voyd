import { describe, expect, it } from "vitest";
import {
  renderNodeToString,
  renderVxToString,
  renderVxPage,
} from "../server.js";
import { decodeHydrationData, decodeVxSeed } from "../payload.js";
import { button, element, text } from "./fixtures.js";

describe("VX server output", () => {
  it("exposes only the public seed and preserves typed data outside scripts", () => {
    const seed = {
      version: 3,
      value: { count: 42n, title: "</script>&", data: new Uint8Array([1]) },
    };
    const { html, seedData } = renderVxPage({
      tree: button("private dispatch", "Open"),
      seed,
    });
    expect(html).toBe("<button>Open</button>");
    expect(seedData).not.toMatch(/[<>&]|private dispatch/);
    expect(decodeVxSeed(seedData)).toEqual(seed);
    for (const bad of [
      '{"version":1}',
      '{"version":0,"value":7}',
      '{"version":1.5,"value":7}',
    ])
      expect(() => decodeVxSeed(bad)).toThrow(/seed/);
  });
  it("escapes text, attributes and embedded hydration data independently", async () => {
    const tree = element("section", {
      attrs: { title: '"hi" & <ok>', data_id: "test", aria_label: "Box" },
      children: [
        text("a\rb</script><b> & "),
        button({ $variant: "Save" }, "Save", true),
      ],
    });
    const { html, hydrationData } = await renderVxToString({ tree });
    expect(html).toBe(
      '<section title="&quot;hi&quot; &amp; &lt;ok&gt;" data-id="test" aria-label="Box">a&#13;b&lt;/script&gt;&lt;b&gt; &amp; <button disabled>Save</button></section>',
    );
    expect(hydrationData).not.toMatch(/[<>&]/);
    expect(decodeHydrationData(hydrationData)).toEqual({
      version: 1,
      root: tree,
    });
  });

  it("preserves typed messages that exceed the JSON data model", async () => {
    const tree = button(
      {
        $variant: "Restore",
        id: -9223372036854775808n,
        bytes: new Uint8Array([0, 1, 255]),
        measurements: [
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          -0,
        ],
      },
      "Restore",
    );
    const frame = { version: 1, root: tree };
    const output = await renderVxToString({ frame });
    expect(decodeHydrationData(output.hydrationData)).toEqual(frame);
    expect(() =>
      decodeHydrationData(output.hydrationData.replace("[0,1,255]", "[256]")),
    ).toThrow(/typed/);
  });

  it("represents forms and void elements in browser-parsable HTML", () => {
    const form = element("form", {
      children: [
        element("input", { attrs: { checked: true, disabled: false } }),
        element("textarea", { attrs: { value: "\n<one>" } }),
        element("pre", { children: [text("\n\ntwo")] }),
      ],
    });
    expect(renderNodeToString(form)).toBe(
      "<form><input checked><textarea>\n\n&lt;one&gt;</textarea><pre>\n\n\ntwo</pre></form>",
    );
  });
});
