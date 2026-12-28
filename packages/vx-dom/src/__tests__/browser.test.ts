// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  createVxDomRenderer,
  hydrateVxApp,
  readVoydHydrationRoot,
} from "../browser.js";
import { renderVxToString } from "../server.js";
import { button, element, text } from "./fixtures.js";

describe("VX hydration and reconciliation", () => {
  it("preserves early select edits, then follows the model through later renders", async () => {
    const tree = element("select", {
      attrs: { value: "one" },
      children: [
        element("option", { children: [text("one")] }),
        element("optgroup", {
          attrs: { label: "More" },
          children: [
            element("option", {
              attrs: { value: "2" },
              children: [text("two")],
            }),
          ],
        }),
      ],
      events: [{ event: "change", message: "choose" }],
    });
    const { html, hydrationData } = await renderVxToString({ tree });
    expect(html).toContain("<select><option selected>one</option>");
    const container = document.createElement("main");
    container.innerHTML = html;
    const select = container.querySelector("select")!;
    select.value = "2";
    const dispatch = vi.fn();
    const app = await hydrateVxApp({ container, hydrationData, dispatch });
    await app.idle();
    expect(select.value).toBe("2");
    expect(dispatch).toHaveBeenCalledWith("choose", {
      event: "change",
      value: "2",
      checked: false,
    });
    await app.render(tree);
    expect(select.value).toBe("one");
    app.dispose();
  });

  it("keeps portable event routing to the nearest enabled handler", () => {
    const container = document.createElement("main");
    const dispatch = vi.fn();
    const renderer = createVxDomRenderer(container, { dispatch });
    renderer.render(
      element("div", {
        events: [{ event: "click", message: "outer" }],
        children: [button("inner", "inner")],
      }),
    );
    container.querySelector("button")!.click();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      "inner",
      expect.anything(),
    );
    renderer.dispose();
  });
  it("retains server nodes and dispatches only the current typed message", async () => {
    const container = document.createElement("main");
    const { html, hydrationData } = await renderVxToString({
      tree: button({ $variant: "Cancel" }, "Cancel"),
    });
    container.innerHTML = html;
    const node = container.querySelector("button")!;
    const onHydrationMismatch = vi.fn();
    const dispatch = vi.fn();
    const mounted = await hydrateVxApp({
      container,
      hydrationData,
      onHydrationMismatch,
      dispatch,
    });
    expect(onHydrationMismatch).not.toHaveBeenCalled();
    expect(container.firstChild).toBe(node);
    await mounted.render(button({ $variant: "Save" }, "Save"));
    node.click();
    await mounted.idle();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenLastCalledWith(
      { $variant: "Save" },
      expect.objectContaining({ event: "click" }),
    );
    await mounted.render(button({ $variant: "Save" }, "Saving", true));
    expect(node.textContent).toBe("Saving");
    expect(node.disabled).toBe(true);
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await mounted.idle();
    mounted.dispose();
    expect(container.childNodes).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("keeps keyed elements stable through insertions and reordering", () => {
    const container = document.createElement("div");
    const renderer = createVxDomRenderer(container);
    const rows = (...keys: string[]) =>
      element("ul", {
        children: keys.map((key) =>
          element("li", { key, children: [text(key)] }),
        ),
      });
    renderer.render(rows("a", "b"));
    const [a, b] = container.querySelectorAll("li");
    renderer.render(rows("c", "b", "a"));
    const list = container.querySelectorAll("li");
    expect(container.textContent).toBe("cba");
    expect(list[1]).toBe(b);
    expect(list[2]).toBe(a);
    renderer.render(rows("a"));
    expect(container.querySelector("li")).toBe(a);
  });

  it("delegates clicks from descendants and prevents form navigation", () => {
    const container = document.createElement("div");
    const dispatch = vi.fn();
    const renderer = createVxDomRenderer(container, { dispatch });
    renderer.render(
      element("form", {
        events: [{ event: "submit", message: "save" }],
        children: [
          element("a", {
            attrs: { href: "#edit" },
            events: [{ event: "click", message: "edit" }],
            children: [element("span", { children: [text("Edit")] })],
          }),
        ],
      }),
    );
    const linkText = container.querySelector("span")!;
    const form = container.querySelector("form")!;
    const options = { bubbles: true, cancelable: true };
    expect(linkText.dispatchEvent(new MouseEvent("click", options))).toBe(
      false,
    );
    expect(form.dispatchEvent(new Event("submit", options))).toBe(false);
    renderer.detach();
    expect(form.dispatchEvent(new Event("submit", options))).toBe(true);
    expect(dispatch.mock.calls.map(([msg]) => msg)).toEqual(["edit", "save"]);
    renderer.dispose();
  });

  it("reports and repairs hydration mismatches, rejecting invalid next trees before mutation", () => {
    const container = document.createElement("main");
    container.innerHTML = '<p id="stale">old</p><hr>';
    const onHydrationMismatch = vi.fn();
    const renderer = createVxDomRenderer(container, { onHydrationMismatch });
    renderer.hydrate(element("p", { children: [text("new")] }));
    expect(
      onHydrationMismatch.mock.calls.map(([issue]) => issue.reason),
    ).toEqual(["children", "attributes", "text"]);
    expect(container.innerHTML).toBe("<p>new</p>");
    expect(() =>
      renderer.render(
        element("p", { children: [text("bad"), element("script")] }),
      ),
    ).toThrow();
    expect(container.innerHTML).toBe("<p>new</p>");
  });

  it("preserves input typed before hydration and reports it once", async () => {
    const tree = element("input", {
      attrs: { value: "initial" },
      events: [{ event: "input", message: "edit" }],
    });
    const output = await renderVxToString({ tree });
    const scope = document.createElement("section");
    scope.innerHTML =
      '<div id="app">' +
      output.html +
      '</div><script type="application/json" data-voyd-hydration="#app">' +
      output.hydrationData +
      "</script>";
    const field = scope.querySelector("input")!;
    field.value = "draft";
    const dispatch = vi.fn();
    const mounted = await hydrateVxApp({
      ...readVoydHydrationRoot("#app", scope),
      dispatch,
    });
    await mounted.idle();
    expect(field.value).toBe("draft");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith("edit", {
      event: "input",
      value: "draft",
      checked: false,
    });
    await mounted.render(tree);
    expect(field.value).toBe("initial");
    mounted.dispose();
  });

  it("distinguishes the browser's checkbox defaults from a user edit", async () => {
    const tree = element("input", {
      attrs: { type: "checkbox", checked: false },
      events: [{ event: "input", message: "check" }],
    });
    const output = await renderVxToString({ tree });
    const container = document.createElement("main");
    container.innerHTML = output.html;
    const field = container.querySelector("input")!;
    const dispatch = vi.fn();
    const renderer = createVxDomRenderer(container, { dispatch });
    renderer.hydrate(tree);
    expect(dispatch).not.toHaveBeenCalled();
    field.checked = true;
    renderer.hydrate(tree);
    expect(field.checked).toBe(true);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      "check",
      expect.objectContaining({ checked: true }),
    );
    renderer.dispose();
  });

  it("requires an unambiguous root and non-executable payload", () => {
    const scope = document.createElement("main");
    const payload =
      '<script type="application/json" data-voyd-hydration="#app">{}</script>';
    const app = '<div id="app"></div>';
    for (const markup of [
      app,
      payload,
      app + app + payload,
      app + payload + payload,
    ]) {
      scope.innerHTML = markup;
      expect(() => readVoydHydrationRoot("#app", scope)).toThrow(/one VX/);
    }
  });
});
