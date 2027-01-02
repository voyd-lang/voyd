import { once } from "node:events";
import { existsSync } from "node:fs";
import { sdk } from "../../sdk.js";
import { join } from "node:path";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { CompileSuccessResult } from "@voyd-lang/sdk";
import { renderNodeToString } from "@voyd-lang/vx-dom/server";
import {
  createVoydVxAppRuntime,
  hydrateVxApp,
  readVoydHydrationRoot,
  renderVxToString,
} from "@voyd-lang/vx-dom";
import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";

const controls = `
use pkg::vx::all

pub union Msg
  Save
  Cancel

pub type Model = { title: String, saving: bool }

pub fn view(model: Model) -> portable::Html<Msg>
  controls(model.title, model.saving)

fn controls(title: String, saving: bool) -> portable::Html<Msg>
  portable::node<Msg>(<section />, [
    portable::plain<Msg>(<h2>{title}</h2>),
    portable::on<Msg>(<button disabled={saving}>Save</button>, event: "click", message: Msg::Save {}),
    portable::on<Msg>(<button>Cancel</button>, event: "click", message: Msg::Cancel {})
  ])

pub fn update(model: Model, message: Msg) -> Model
  message.match
    Save: { title: "Saving", saving: true }
    Cancel: { title: "Cancelled", saving: false }

pub fn checkbox(model: Model) -> portable::Html<Msg>
  portable::node<Msg>(<label />, [
    portable::on<Msg>(<input aria-label="Ready" type="checkbox" checked={model.saving} />, event: "input", message: Msg::Save {}),
    portable::plain<Msg>(if model.saving: <strong>Ready</strong> else: <em>Off</em>)
  ])

pub fn toggle(model: Model, message: Msg, input: portable::Input) -> Model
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

it("renders the same static cases in Voyd without grants and in the DOM adapter", async () => {
  const program = await compile(
    await readFile(
      join(import.meta.dirname, "../fixtures/vx/static.voyd"),
      "utf8",
    ),
    true,
  );
  const samples = (await program.run({ entryName: "samples" })) as {
    name: string;
    tree: unknown;
    expected?: string;
  }[];
  expect(samples.length).toBeGreaterThan(0);
  await expect(program.run({ entryName: "main" })).resolves.toBe(
    samples.length,
  );
  for (const { name, tree, expected } of samples) {
    if (expected === undefined) {
      expect(() => renderNodeToString(tree), name).toThrow();
    } else {
      expect(renderNodeToString(tree), name).toBe(expected);
    }
  }
});

it("lowers a different element library through ordinary functions in source order", async () => {
  const program = await compile(
    `
mod pieces
  pub obj Piece { label: String, action: i32 }

  @markup()
  pub mod phrases
    use super::Piece
    pub fn child(value: String) -> Piece
      Piece { label: value, action: 0 }
    pub fn child(value: i32) -> Piece = child("\${value}")

  pub fn Action({ on_click: i32, children: Array<Piece> }) -> Piece
    var label = ""
    for child in children:
      label = label + child.label
    Piece { label, action: on_click }

use self::pieces::{ Piece, phrases as caption, Action as Build }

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
  it("keeps the last working SSR build and serves literal routes in Chromium", async () => {
    const { createServer } = await import("vite");
    const { vxSsr } = await import("@voyd-lang/sdk/vx-ssr");
    const { launchChromium } =
      await import("../../../scripts/testing/headless-chromium.mjs");
    const repo = join(import.meta.dirname, "../../..");
    const tmp = await mkdtemp(join(repo, ".tmp-voyd-sdk-pages-"));
    // Only a server module inside the source tree is private.
    const root = join(tmp, "server");
    const browser = await launchChromium();
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      await cp(join(repo, "apps/cli/templates/vx-ssr"), root, {
        recursive: true,
      });
      const source = (name: string) => join(root, "src", name + ".voyd");
      const routes = await readFile(source("routes"), "utf8");
      await writeFile(
        source("routes"),
        routes.replaceAll("/people/", "/__people.v1/"),
      );
      const site = await readFile(source("site"), "utf8");
      await writeFile(
        source("site"),
        site.replace(
          "{outlet}",
          `
    <div id="details">{outlet}</div>
    {ssr::link("Details", "#details")}
    {ssr::link("Search", "/__people.v1/ada?q=two words")}`,
        ),
      );
      server = await createServer({
        configFile: false,
        logLevel: "silent",
        plugins: [vxSsr({ root, web: { origin: "http://localhost:5173" } })],
        server: { host: "127.0.0.1", port: 0, watch: null },
      });
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw Error("No dev port");
      const url = "http://127.0.0.1:" + address.port;
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on("request", (req) => {
        if (req.url().includes("/__vx/seed?")) requests.push(req.url());
      });
      await page.goto(url + "/index.html?from=shortcut", {
        waitUntil: "networkidle",
      });
      expect(page.url()).toBe(url + "/?from=shortcut");
      await page.getByText("Details", { exact: true }).click();
      expect(page.url()).toBe(url + "/?from=shortcut#details");
      await page.locator('a[href="/__people.v1/ada"]').click();
      await page.locator("input").waitFor();
      expect(requests).toHaveLength(1);
      await page.goBack();
      await page.locator("#tip").waitFor();
      await page.getByText("Search", { exact: true }).click();
      await page.locator("input").waitFor();
      expect(page.url()).toBe(url + "/__people.v1/ada?q=two%20words");
      expect(requests).toHaveLength(2);
      await page.close();

      const app = join(root, "client/generated/app.wasm");
      const before = await readFile(app);
      const main = await readFile(source("server"), "utf8");
      const errors = vi.spyOn(server.config.logger, "error");
      const sent = vi.spyOn(server.ws, "send");
      await writeFile(
        source("site"),
        site.replace("Refresh data", "Reload data"),
      );
      await writeFile(
        source("server"),
        main.replace(
          /pub fn main[^]*?\n\n/,
          "pub fn main() -> void\n  void\n\n",
        ),
      );
      server.watcher.emit("all", "change", source("server"));
      await vi.waitFor(() => expect(errors).toHaveBeenCalled(), {
        timeout: 20000,
      });
      expect((await readFile(app)).equals(before)).toBe(true);
      expect(await (await fetch(url)).text()).toContain("Refresh data");
      await writeFile(source("server"), main);
      server.watcher.emit("all", "change", source("server"));
      await vi.waitFor(
        () => expect(sent).toHaveBeenCalledWith({ type: "full-reload" }),
        { timeout: 20000 },
      );
      expect((await readFile(app)).equals(before)).toBe(false);
      expect(await (await fetch(url)).text()).toContain("Reload data");
      const save = (origin: string) =>
        fetch(url + "/api/tips/1", {
          method: "POST",
          headers: {
            origin,
            "Content-Type": "application/json",
            "X-Voyd-CSRF": "1",
          },
          body: JSON.stringify({ saved: true }),
        });
      expect((await save("http://localhost:5174")).status).toBe(403);
      expect((await save("http://localhost:5173")).status).toBe(200);
    } finally {
      await browser.close();
      await server?.close();
      await rm(tmp, { recursive: true, force: true });
    }
  }, 90000);

  it("serves the optimized SSR starter and navigates with public seeds in Chromium", async () => {
    const { build, preview } = await import("vite");
    const { launchChromium } =
      await import("../../../scripts/testing/headless-chromium.mjs");
    const { createServer } = await import("node:net");
    const repo = join(import.meta.dirname, "../../..");
    const root = await mkdtemp(join(repo, ".tmp-voyd-sdk-pages-"));
    const browser = await launchChromium();
    let server: Awaited<ReturnType<typeof preview>> | undefined;
    try {
      await cp(join(repo, "apps/cli/templates/vx-ssr"), root, {
        recursive: true,
      });
      const config = {
        configFile: join(root, "vite.config.js"),
        logLevel: "error" as const,
      };
      await build(config);
      expect(existsSync(join(root, ".data"))).toBe(false);
      // Pin the browser origin before starting the API, just like --port.
      const probe = createServer().listen(0, "localhost");
      await once(probe, "listening");
      const address = probe.address();
      await probe[Symbol.asyncDispose]();
      if (!address || typeof address === "string")
        throw Error("No preview port");
      server = await preview({ ...config, preview: { port: address.port } });
      expect(existsSync(join(root, ".data", "collections"))).toBe(true);
      const url = "http://localhost:" + address.port;
      const unprotected = await fetch(url + "/api/tips/1", {
        method: "POST",
        headers: { origin: url, "Content-Type": "application/json" },
        body: JSON.stringify({ saved: true }),
      });
      expect(unprotected.status).toBe(403);
      expect(await (await fetch(url + "/people/ada")).text()).toContain(
        "<h1>@ada</h1>",
      );
      expect((await fetch(url + "/missing")).status).toBe(404);
      expect((await fetch(url + "/api/tips/2")).status).toBe(404);
      expect((await fetch(url + "/server.wasm")).status).toBe(404);
      const page = await browser.newPage();
      const paths: string[] = [];
      page.on("request", (req) => {
        const request = new URL(req.url());
        if (request.pathname === "/__vx/seed")
          paths.push(request.searchParams.get("path")!);
      });
      await page.goto(url, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Get a tip" }).click();
      await page
        .locator("#tip")
        .filter({ hasText: "Open the profile" })
        .waitFor();
      const tipResponse = (method: string) =>
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/api/tips/1") &&
            response.request().method() === method,
        );
      const posted = tipResponse("POST");
      await page.getByRole("button", { name: "Save tip" }).click();
      expect(await (await posted).json()).toMatchObject({ saved: true });
      const read = tipResponse("GET");
      await page.getByRole("button", { name: "Recheck tip" }).click();
      expect(await (await read).json()).toMatchObject({ saved: true });
      await page.getByRole("button", { name: "Saved" }).waitFor();
      expect(paths).toEqual([]);
      await page.locator('a[href="/people/ada"]').click();
      const input = page.locator("input");
      await input.fill("draft");
      const release = Promise.withResolvers<void>();
      await page.route(
        "**/__vx/seed?*",
        async (route) => {
          await release.promise;
          await route.continue();
        },
        { times: 1 },
      );
      const response = page.waitForResponse((r) =>
        r.url().includes("/__vx/seed"),
      );
      await page.getByRole("button", { name: "Refresh data" }).click();
      const pending = page.getByRole("status");
      await pending.waitFor();
      await input.fill("edited while waiting");
      release.resolve();
      await response;
      await pending.waitFor({ state: "hidden" });
      expect(await input.inputValue()).toBe("edited while waiting");
      await page.goBack();
      await page.locator("#tip").waitFor();
      await page.goForward();
      expect(await input.inputValue()).toBe("");
      expect(paths).toEqual(["/people/ada", "/people/ada", "/", "/people/ada"]);

      const posts = "/people/ada/posts";
      await input.fill("survives descendants");
      await page.getByRole("link", { name: "Posts", exact: true }).click();
      const first = page.locator("ol li").first();
      await first.filter({ hasText: "In the garden" }).waitFor();
      await page.getByRole("link", { name: "Oldest first" }).click();
      await first.filter({ hasText: "Morning walk" }).waitFor();
      expect(page.url()).toBe(url + posts + "?sort=oldest");
      await page.goBack();
      await first.filter({ hasText: "In the garden" }).waitFor();
      await page.goForward();
      await first.filter({ hasText: "Morning walk" }).waitFor();
      expect(await input.inputValue()).toBe("survives descendants");

      const query = "?sort=oldest&tag=dogs+only&tag=a%26b";
      const before = paths.length;
      const direct = await page.goto(url + posts + query, {
        waitUntil: "networkidle",
      });
      const source = await direct!.text();
      expect(source).toContain("<h1>@ada</h1>");
      expect(source).toContain("<li>Morning walk</li>");
      expect(paths).toHaveLength(before);
      const doc = JSON.parse(
        (await page.locator("#vx-seed").textContent())!,
      ).value;
      expect(doc.location.params).toEqual([
        { name: "sort", value: "oldest" },
        { name: "tag", value: "dogs only" },
        { name: "tag", value: "a&b" },
      ]);
      expect(doc.entries).toHaveLength(2);
      for (const failure of ["missing field", "wrong order"]) {
        await page.route(
          "**/__vx/seed?*",
          async (route) => {
            const response = await route.fetch();
            const json = await response.json();
            if (failure === "missing field") delete json.value.entries[0].bio;
            else json.value.entries.reverse();
            await route.fulfill({ response, json });
          },
          { times: 1 },
        );
        await input.fill("keep on failure");
        await page.getByRole("button", { name: "Refresh data" }).click();
        await page
          .getByRole("alert")
          .filter({ hasText: "Unexpected page response" })
          .waitFor();
        expect(await input.inputValue()).toBe("keep on failure");
        await page.getByRole("link", { name: "Retry" }).click();
        await page.getByRole("alert").waitFor({ state: "hidden" });
        expect(await input.inputValue()).toBe("keep on failure");
      }
    } finally {
      await browser.close();
      await server?.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60000);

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
              "timers",
              "window",
              "channels",
              "storage.read",
              "storage.write",
              "document",
              "clipboard.write",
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
        (code) => VoydProbe.mount({ code, services: ["time.sleep"] }),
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
            services: [
              "navigation.location",
              "navigation.history",
              "storage.read",
              "storage.write",
              "document",
              "keyboard",
            ],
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
        (code) => VoydProbe.mount({ code, services: ["canvas.draw"] }),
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
use pkg::vx::all
use pkg::vx::browser::element_ref
use pkg::vx::canvas::{ Canvas, CanvasMeasure, Draw, draw }

fn init() -> String
  perform<String>() do:
    let target = element_ref("pad")
    let metrics = CanvasMeasure::measure("12px serif", "Hello")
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

fn view(status: String) -> Html
  <section><canvas id="pad" /><p>{status}</p></section>

pub fn main(): (AppRuntime, Canvas) -> void
  run(init: init, update: (model, msg: String) => msg, view: view)
`,
        false,
      );
      await page.evaluate(
        (code) =>
          VoydProbe.mount({
            code,
            services: ["canvas.draw", "canvas.measure"],
          }),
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
