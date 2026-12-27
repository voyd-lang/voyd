import { sdk } from "../../sdk.js";
import { join } from "node:path";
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
    <button disabled={saving} on_click={Msg::Save {}}>Save</button>
    <button on_click={Msg::Cancel {}}>Cancel</button>
  </section>

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }

pub fn checkbox(model: Model) -> Html<Msg>
  <label>
    <input aria-label="Ready" type="checkbox" checked={model.saving} on_input={Msg::Save {}} />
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
    <button on_click={"private message"} disabled>Save</button>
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
