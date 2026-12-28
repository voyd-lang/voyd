import { sdk } from "../../sdk.js";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { vxRenderer, type CompileSuccessResult } from "@voyd-lang/sdk";
import {
  createVoydVxAppRuntime,
  hydrateVxApp,
  readVoydHydrationRoot,
  renderVxToString,
} from "@voyd-lang/vx-dom";
import { Window } from "happy-dom";
import { expect, it } from "vitest";

const controls = `
use std::vx::all

pub union Msg
  Save
  Cancel

pub type Model = { title: String, saving: bool }

pub fn view(model: Model) -> Html<Msg>
  controls(model.title, model.saving)

fn controls(title: String, saving: bool) -> Html<Msg>
  <section>
    <h2>{title}</h2>
    {on<Msg>(<button disabled={saving}>Save</button>, event: "click", message: Msg::Save {})}
    {on<Msg>(<button>Cancel</button>, event: "click", message: Msg::Cancel {})}
  </section>

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }

pub fn checkbox(model: Model) -> Html<Msg>
  <label>
    {on<Msg>(<input aria-label="Ready" type="checkbox" checked={model.saving} />, event: "input", message: Msg::Save {})}
    {if model.saving then: <strong>Ready</strong> else: <em>Off</em>}
  </label>

pub fn toggle(model: Model, message: Msg, input: VxInput) -> Model
  { title: input.event, saving: input.checked }
`;

const model = { title: "<edit> & </script>", saving: false };

async function compile(
  source: string,
  optimize: boolean,
): Promise<CompileSuccessResult<unknown>> {
  const result = await sdk.compile({ source, optimize });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

async function serverPage(
  program: CompileSuccessResult<unknown>,
  entryName = "view",
): Promise<string> {
  const tree = await program.run({ entryName, args: [model] });
  const { html, hydrationData } = await renderVxToString({ tree });
  if (entryName === "view")
    expect(html).toBe(
      "<section><h2>&lt;edit&gt; &amp; &lt;/script&gt;</h2><button>Save</button><button>Cancel</button></section>",
    );
  return (
    '<div id="voyd-app">' +
    html +
    '</div><script type="application/json" data-voyd-hydration="#voyd-app">' +
    hydrationData +
    "</script>"
  );
}

it.each([false, true])(
  "hydrates a compiled view and executes the typed update once (optimize=%s)",
  async (optimize) => {
    const program = await compile(controls, optimize);
    const window = new Window({
      settings: { disableJavaScriptEvaluation: true },
    });
    try {
      const page = window.document as unknown as Document;
      page.body.innerHTML = await serverPage(program);
      const root = readVoydHydrationRoot("#voyd-app", page);
      const [save, cancel] = root.container.querySelectorAll("button");
      const messages: unknown[] = [];
      const app = createVoydVxAppRuntime({
        host: {
          run(options) {
            if (options.entryName === "update") messages.push(options.args[1]);
            return program.run(options);
          },
        },
        initialModel: model,
      });
      const mounted = await hydrateVxApp({ ...root, app });
      try {
        expect(page.querySelector("h2")?.textContent).toBe(model.title);
        expect(page.querySelector("button")).toBe(save);
        save.click();
        await mounted.idle();
        expect(save.disabled).toBe(true);
        expect(page.querySelector("h2")?.textContent).toBe("Saving");
        save.click();
        await mounted.idle();
        expect(messages).toEqual([{ $variant: "Save" }]);
        cancel.click();
        await mounted.idle();
        expect(messages).toEqual([
          { $variant: "Save" },
          { $variant: "Cancel" },
        ]);
        expect(save.disabled).toBe(false);
        expect(mounted.getSnapshot()).toEqual({
          title: "Cancelled",
          saving: false,
        });
      } finally {
        mounted.dispose();
      }
      const check = createVoydVxAppRuntime({
        host: program,
        initialModel: model,
        withEvent: true,
        exports: { view: "checkbox", update: "toggle" },
      });
      const output = await renderVxToString({ tree: await check.render() });
      root.container.innerHTML = output.html;
      const checkbox = root.container.querySelector("input")!;
      expect(checkbox.getAttribute("aria-label")).toBe("Ready");
      const mountedCheck = await hydrateVxApp({
        container: root.container,
        hydrationData: output.hydrationData,
        app: check,
      });
      try {
        await mountedCheck.idle();
        expect(mountedCheck.getSnapshot()).toEqual(model);
        checkbox.click();
        await mountedCheck.idle();
        expect(mountedCheck.getSnapshot()).toEqual({
          title: "input",
          saving: true,
        });
        expect(root.container.querySelector("strong")?.textContent).toBe(
          "Ready",
        );
      } finally {
        mountedCheck.dispose();
      }
    } finally {
      await window.happyDOM.close();
    }
  },
);

it("renders static VX through a grant and reports policy failures to Voyd", async () => {
  const program = await compile(
    `
use std::vx::all

fn page(href: String) -> Html<String>
  <article>
    <a href={href} title={"A & B"}>{"<post>"}</a>
    {on<String>(<button disabled>Save</button>, event: "click", message: "private message")}
  </article>

pub fn main(href: String): VxRenderer -> Result<String, String>
  render_static(page(href))
`,
    true,
  );
  const call = { entryName: "main", args: ["about.html"] };
  await expect(program.run(call)).rejects.toMatchObject({
    name: "UnhandledCapabilityError",
  });
  const grants = [vxRenderer()];
  await expect(program.run({ ...call, grants })).resolves.toEqual({
    $variant: "Ok",
    value:
      '<article><a title="A &amp; B" href="about.html">&lt;post&gt;</a><button disabled>Save</button></article>',
  });
  await expect(
    program.run({ ...call, grants, args: ["javascript:alert(1)"] }),
  ).resolves.toEqual({
    $variant: "Err",
    error: expect.stringContaining("unsupported link protocol"),
  });
});

it("lowers a different element library through ordinary functions in source order", async () => {
  const program = await compile(
    `
mod pieces
  pub obj Piece { label: String, action: i32 }

  @text()
  pub fn phrase(value: String) -> Piece
    Piece { label: value, action: 0 }

  pub fn Action({ on_click: i32, children: Array<Piece> }) -> Piece
    var label = ""
    for child in children:
      label = label + child.label
    Piece { label, action: on_click }

use self::pieces::{ Piece, phrase as caption, Action as Build }

fn next(~n: i32) -> i32
  n += 1
  n

pub fn main() -> Piece
  var sequence = 0
  <Build on_click={next(~sequence)}>Step {next(~sequence)}</Build>
`,
    false,
  );
  expect(await program.run({ entryName: "main" })).toEqual({
    label: "Step 2",
    action: 1,
  });
});

declare const VoydProbe: typeof import("./vx-client.js");

if (process.env.VOYD_BROWSER || process.env.VOYD_BROWSER_TEST === "1") {
  it("runs navigation, browser services and a high-density canvas in Chromium", async () => {
    const { launchChromium } =
      await import("../../../scripts/testing/headless-chromium.mjs");
    const client = await bundleClient();
    const browser = await launchChromium();
    try {
      const page = await browser.newPage({ deviceScaleFactor: 2 });
      await page.route("https://vx.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<div id="root"></div>',
        }),
      );
      await page.goto("https://vx.test/notes");
      await page.addScriptTag({ content: client });
      const code = async (name: string) => {
        const source = await readFile(
          join(
            import.meta.dirname,
            "../../../packages/reference/examples",
            name + ".voyd",
          ),
          "utf8",
        );
        const result = await compile(source, true);
        return Buffer.from(result.wasm).toString("base64");
      };
      const inspect = () => page.evaluate(() => VoydProbe.inspect());
      const dispose = () => page.evaluate(() => VoydProbe.dispose());
      const services = await compile(
        await readFile(
          join(import.meta.dirname, "../fixtures/vx/services.voyd"),
          "utf8",
        ),
        true,
      );
      await page.evaluate(() => {
        const outside = document.createElement("input");
        outside.id = "outside";
        document.body.append(outside);
        // Never interact with the system clipboard in a browser test.
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async () => {
              throw new DOMException("Clipboard denied", "NotAllowedError");
            },
          },
        });
      });
      await page.evaluate(
        (code) =>
          VoydProbe.mount({
            code,
            services: [
              "time",
              "window",
              "channels",
              "storage",
              "document",
              "clipboard",
            ],
          }),
        Buffer.from(services.wasm).toString("base64"),
      );
      await expect
        .poll(() => page.locator("#root p").textContent())
        .toBe("Clipboard denied");
      expect(
        await page.evaluate(
          () => (document.activeElement as HTMLInputElement).selectionEnd,
        ),
      ).toBe(4);
      await page.setViewportSize({ width: 480, height: 720 });
      await expect
        .poll(() => page.locator("output").textContent())
        .toBe("true 480 true true");
      expect((await inspect()).subscriptions).toBe(3);
      // Both native edits arrive before the first redraw. Writing the
      // earlier snapshot back would move the caret to the end of the field.
      await page.locator("#title").evaluate((input: HTMLInputElement) => {
        for (const value of ["ed", "edit"]) {
          input.value = value;
          input.dispatchEvent(
            new InputEvent("input", { inputType: "insertText" }),
          );
        }
        input.setSelectionRange(1, 2);
      });
      await inspect();
      expect(
        await page
          .locator("#title")
          .evaluate((input: HTMLInputElement) => [
            input.value,
            input.selectionStart,
            input.selectionEnd,
          ]),
      ).toEqual(["edit", 1, 2]);
      await page.locator("#title").selectText();
      await page.keyboard.type("new");
      await inspect();
      await page.getByRole("button", { name: "Add" }).click();
      await inspect();
      expect(await page.locator("#root p").textContent()).toBe("Submitted new");
      expect(await dispose()).toMatchObject({ listeners: 0, subscriptions: 0 });
      await page.evaluate(
        (code) => VoydProbe.mount({ code, services: ["time"] }),
        await code("editors"),
      );
      for (const name of ["B", "A"]) {
        // Reorder again without the browser's state-preserving move API.
        if (name === "A")
          await page.locator("#root main").evaluate((node) => {
            Object.defineProperty(node, "moveBefore", { value: undefined });
          });
        const editor = page.getByRole("textbox", { name });
        await editor.focus();
        await page
          .getByRole("button", { name: "Reverse" })
          .evaluate((button: HTMLElement) => button.click());
        await inspect();
        expect(
          await editor.evaluate(
            (input) =>
              document.activeElement === input &&
              document.querySelector("#root input") === input,
          ),
        ).toBe(true);
      }
      await dispose();
      await page.evaluate(
        (code) =>
          VoydProbe.mount({
            code,
            services: ["navigation", "document", "storage", "keyboard"],
          }),
        await code("browser"),
      );
      const archive = page.getByRole("link", { name: "Archive" });
      await archive.click();
      expect((await inspect()).subscriptions).toBe(2);
      expect(await page.title()).toBe("/archive");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe(
        "heading",
      );
      await page.goBack();
      await page.waitForFunction(() => document.title === "/notes");
      const select = page.getByLabel("Show");
      await select.selectOption("starred");
      await page.getByRole("button").click();
      await page.waitForFunction(
        () => document.querySelector("output")?.textContent === "Saved",
      );
      expect(
        await page.evaluate(() => localStorage.getItem("notes.filter")),
      ).toBe("starred");
      await page.keyboard.press("Escape");
      await inspect();
      expect(await select.inputValue()).toBe("all");
      await page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException("Quota reached", "QuotaExceededError");
        };
      });
      await page.getByRole("button").click();
      await page.waitForFunction(() =>
        document.querySelector("output")?.textContent?.includes("Quota"),
      );
      expect(await dispose()).toMatchObject({ listeners: 0, subscriptions: 0 });

      const sketch = await code("canvas");
      await page.evaluate(
        (code) => VoydProbe.mount({ code, services: ["canvas"] }),
        sketch,
      );
      const pad = page.locator("canvas");
      const pixel = (x: number, y: number) =>
        pad.evaluate(
          (node, [x, y]) =>
            Array.from(
              (node as HTMLCanvasElement)
                .getContext("2d")!
                .getImageData(x * 2, y * 2, 1, 1).data,
            ),
          [x, y],
        );
      const blue = [3, 105, 161, 255];
      await expect.poll(() => pixel(140, 80)).toEqual(blue);
      expect(await pad.getAttribute("width")).toBe("560");
      const bounds = (await pad.boundingBox())!;
      expect(bounds.width).toBe(280);
      await page.mouse.move(bounds.x + 140, bounds.y + 80);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 40, bounds.y + 30);
      await expect.poll(() => pixel(40, 30)).toEqual(blue);
      await page.mouse.up();
      await page.mouse.move(bounds.x + 60, bounds.y + 50);
      await inspect();
      expect(await pixel(40, 30)).toEqual(blue);
      expect(await pixel(140, 80)).toEqual([224, 242, 254, 255]);
      expect(await dispose()).toMatchObject({ listeners: 0, subscriptions: 0 });

      const invalid = await compile(
        `
use std::task::TaskRuntime
use std::vx::all
use std::vx::app::all
use std::vx::browser::element_ref
use std::vx::canvas::{ Canvas, Draw, draw }

fn init() -> String
  perform<String>() do:
    let target = element_ref("pad")
    let metrics = Canvas::measure("12px serif", "Hello")
    match metrics
      Ok { value }: assert(value.width > 0.0)
      Err { error }: panic(error)
    let ok = draw(target, width: 64, height: 64, commands: [
      Draw::Begin {},
      Draw::Move { x: 0.0, y: 0.0 },
      Draw::ArcTo { x1: 32.0, y1: 0.0, x2: 32.0, y2: 32.0, radius: 10.0 },
      Draw::Ellipse { x: 2.0, y: 2.0, radius_x: 2.0, radius_y: 1.0, rotation: 0.0, start: 0.0, end: 3.14, anticlockwise: false },
      Draw::FillRect { x: 0.0, y: 0.0, width: 64.0, height: 64.0 }
    ])
    assert(ok is Ok)
    match draw(target, width: 1, height: 1, commands: [Draw::Save {}])
      Err { error }: error
      Ok: "unexpected success"
  ""

fn view(status: String) -> View<String>
  <section><canvas id="pad" /><p>{status}</p></section>

pub fn main(): (Ui, TaskRuntime, Canvas) -> void
  run(init: init, update: (model, msg: String) => msg, view: view)
`,
        false,
      );
      await page.evaluate(
        (code) => VoydProbe.mount({ code, services: ["canvas"] }),
        Buffer.from(invalid.wasm).toString("base64"),
      );
      await page.waitForFunction(() =>
        document.querySelector("p")?.textContent?.includes("Unbalanced"),
      );
      expect(await pixel(20, 20)).toEqual([0, 0, 0, 255]);
      expect(await pad.getAttribute("width")).toBe("128");
      await dispose();
    } finally {
      await browser.close();
    }
  }, 60000);

  it("runs the server-rendered controls and their Wasm update in Chromium", async () => {
    const { launchChromium } =
      await import("../../../scripts/testing/headless-chromium.mjs");
    const program = await compile(controls, true);
    const client = await bundleClient();
    const code = Buffer.from(program.wasm).toString("base64");
    const browser = await launchChromium();
    const open = async (checkbox: boolean) => {
      const page = await browser.newPage();
      await page.setContent(
        await serverPage(program, checkbox ? "checkbox" : "view"),
      );
      const control = await page
        .getByRole(checkbox ? "checkbox" : "button", {
          name: checkbox ? "Ready" : "Save",
        })
        .elementHandle();
      await page.addScriptTag({ content: client });
      await page.evaluate((input) => VoydProbe.start(input), {
        code,
        initialModel: model,
        checkbox,
      });
      expect(await control.evaluate((node) => node.isConnected)).toBe(true);
      const observe = () => page.evaluate(() => VoydProbe.observe());
      expect(await observe()).toEqual({ model, messages: [] });
      return { page, control, observe };
    };
    try {
      const save = await open(false);
      expect(await save.page.locator("h2").textContent()).toBe(model.title);
      await save.control.click();
      expect(await save.observe()).toEqual({
        messages: [{ $variant: "Save" }],
        model: { title: "Saving", saving: true },
      });
      expect(await save.control.isDisabled()).toBe(true);
      expect(await save.page.locator("h2").textContent()).toBe("Saving");

      const check = await open(true);
      await check.control.click();
      expect(await check.observe()).toEqual({
        messages: [{ $variant: "Save" }],
        model: { title: "input", saving: true },
      });
      expect(await check.page.locator("strong").textContent()).toBe("Ready");
    } finally {
      await browser.close();
    }
  }, 60000);
}

async function bundleClient() {
  const { build } = await import("vite");
  const bundle = await build({
    configFile: false,
    logLevel: "error",
    resolve: { conditions: ["voyd-source", "browser", "module"] },
    build: {
      write: false,
      target: "esnext",
      lib: {
        entry: join(import.meta.dirname, "vx-client.ts"),
        formats: ["iife"],
        name: "VoydProbe",
      },
    },
  });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!("output" in output)) throw new Error("Expected browser output");
  const script = output.output.find(
    (file) => file.type === "chunk" && file.isEntry,
  );
  if (script?.type !== "chunk") throw new Error("Missing browser entry");
  return script.code;
}
