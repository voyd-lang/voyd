import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type CompileSuccessResult, grant } from "@voyd-lang/sdk";
import {
  browserAuth,
  memoryStorage,
  stepUpError,
} from "@voyd-lang/sdk/browser";
import {
  hydrateVxProgram,
  mountVxProgram,
  renderVxPage,
  type MountedVxProgram,
} from "@voyd-lang/vx-dom";
import { Ui, type Frame } from "@voyd-lang/vx-dom/host";
import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "../../sdk.js";
import {
  buildSocial,
  publicSources,
  src,
} from "../../../examples/vx-ssr/host.js";

const windows: Window[] = [];
const programs = new Map<string, Promise<CompileSuccessResult<unknown>>>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(windows.splice(0).map((win) => win.happyDOM.close()));
});

function host() {
  const win = new Window({ url: "https://vx.test/" });
  windows.push(win);
  const container = win.document.body as unknown as HTMLElement;
  const edit = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(
      new win.Event("input", { bubbles: true }) as unknown as Event,
    );
  };
  return { win, container, edit };
}

async function compile(source: string, optimize = false) {
  const result = await sdk.compile({ source, optimize });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

function example(name: string, optimize = false) {
  const key = name + optimize;
  if (!programs.has(key)) {
    const path = join(
      import.meta.dirname,
      "../../../packages/reference/examples",
      name + ".voyd",
    );
    programs.set(
      key,
      readFile(path, "utf8").then((source) => compile(source, optimize)),
    );
  }
  return programs.get(key)!;
}

function controlledClock() {
  const waits: Array<{ ms: number; signal?: AbortSignal; finish: () => void }> =
    [];
  return {
    waits,
    sleepMillis(ms: number, signal?: AbortSignal) {
      // Intentionally ignore cancellation so old answers can arrive late.
      return new Promise<void>((finish) => {
        waits.push({ ms, signal, finish });
      });
    },
  };
}

async function shutdown(app: MountedVxProgram) {
  await app.dispose();
  await app.dispose();
  expect(app.stats()).toMatchObject({
    activeTasks: 0,
    pendingContinuations: 0,
    queued: 0,
    subscriptions: 0,
    listeners: 0,
    retainedFrames: 0,
  });
}

for (const optimize of [false, true]) {
  it(
    "debounces search and cancels pending work on clear and dispose, optimized=" +
      optimize,
    async () => {
      const program = await example("notes", optimize);
      for (const isolation of [undefined, "worker"] as const) {
        const { container, edit } = host();
        const clock = controlledClock();
        const app = mountVxProgram({
          container,
          program,
          isolation,
          clock,
          services: ["time.sleep"],
        });
        await app.ready;
        const input = container.querySelector("input")!;
        edit(input, "G");
        await vi.waitFor(() => expect(clock.waits).toHaveLength(1));
        expect(container.textContent).toContain("Searching…");
        expect(clock.waits[0].ms).toBe(300);
        edit(input, "ferry");
        await vi.waitFor(() => expect(clock.waits).toHaveLength(2));
        expect(clock.waits[0].signal?.aborted).toBe(true);
        clock.waits[1].finish();
        await vi.waitFor(() =>
          expect(container.textContent).toContain("First ferry"),
        );
        clock.waits[0].finish();
        edit(input, "Garden");
        await vi.waitFor(() => expect(clock.waits).toHaveLength(3));
        container.querySelector("button")!.click();
        await app.idle();
        expect(clock.waits[2].signal?.aborted).toBe(true);
        expect(input.value).toBe("");
        expect(container.textContent).toContain("Try ferry");
        edit(input, "Coffee");
        await vi.waitFor(() => expect(clock.waits).toHaveLength(4));
        await shutdown(app);
        expect(clock.waits[3].signal?.aborted).toBe(true);
        expect(container.innerHTML).toBe("");
      }
    },
    15000,
  );
}

it("runs the same picker on a host that only exchanges frames and control values", async () => {
  const program = await example("picker");
  const frames: Frame[] = [];
  await program.run({
    entryName: "main",
    grants: [
      Ui.present((frame) => {
        const previous = frames.at(-1);
        frames.push(frame);
        return previous ? [previous.id] : [];
      }),
      Ui.receive(() => {
        if (frames.length === 2)
          return { event: { $variant: "Stop" }, last: true };
        const frame = frames[0]!;
        const listener = frame.nodes
          .flatMap((node) =>
            node.$variant === "Element" ? node.listeners : [],
          )
          .find((item) => item.event === "input");
        if (!listener) throw new Error("Missing search control");
        return {
          event: {
            $variant: "Control",
            frame: frame.id,
            slot: listener.slot,
            data: { input: { event: "input", value: "Fo", checked: false } },
          },
          last: false,
        };
      }),
    ],
  });
  const labels = frames.map((frame) =>
    frame.nodes.flatMap((node) =>
      node.$variant === "Text" ? [node.value] : [],
    ),
  );
  expect(labels[0]).toEqual(expect.arrayContaining(["Forest", "Harbor"]));
  expect(labels[1]).toContain("Forest");
  expect(labels[1]).not.toContain("Harbor");
});

it("uses the picker's captured input and button even when a newer edit removes the row", async () => {
  const program = await example("picker");
  const { container, edit } = host();
  const app = mountVxProgram({ container, program });
  await app.ready;
  const input = container.querySelector("input")!;
  const harbor = container.querySelectorAll("button")[2];
  edit(input, "F");
  harbor.click();
  edit(input, "Fo");
  await app.idle();
  expect(container.querySelector("p")!.textContent).toBe("Selected: Harbor");
  expect(container.querySelector("ul")!.textContent).toBe("Forest");
  expect(input.value).toBe("Fo");
  expect(app.stats()).toMatchObject({ frame: 4, retainedFrames: 1 });
  await shutdown(app);
});

it("hydrates from a public seed, preserves early edits and rejects mismatched versions before mounting", async () => {
  const program = await example("notes");
  const { container } = host();
  const seed = {
    version: 1,
    value: { query: "Coffee", results: ["</script> & Coffee"] },
  };
  const tree = await program.run({ entryName: "page", args: [seed.value] });
  const { html, seedData } = renderVxPage({ tree, seed });
  expect(html).toContain("&lt;/script&gt; &amp; Coffee");
  expect(seedData).not.toContain("</script>");
  expect(seedData).not.toContain("listeners");
  container.innerHTML = html;
  const input = container.querySelector("input")!;
  input.value = "ferry";
  const options = { container, program, seed: seedData };
  expect(() => hydrateVxProgram({ ...options, version: 2 })).toThrow(/seed/);
  expect(container.querySelector("input")).toBe(input);
  const clock = controlledClock();
  const mismatch = vi.fn();
  const app = hydrateVxProgram({
    ...options,
    version: 1,
    services: ["time.sleep"],
    clock,
    onHydrationMismatch: mismatch,
  });
  await app.idle();
  expect(mismatch).not.toHaveBeenCalled();
  expect(container.querySelector("input")).toBe(input);
  expect(input.value).toBe("ferry");
  await vi.waitFor(() => expect(clock.waits).toHaveLength(1));
  clock.waits[0].finish();
  await vi.waitFor(() =>
    expect(container.textContent).toContain("First ferry"),
  );
  await shutdown(app);
});

it("resumes after hydration and replaces stale viewer reads on auth invalidation", async () => {
  const program = await compile(`
use pkg::auth
use pkg::auth::SignIn
use std::storage
use std::vx::all

union Model
  Viewer { text: String }
  Pending { step: SignIn }

union Msg
  Refresh { initial: bool }
  Loaded { text: String }

fn subscriptions(model: Model) -> Sub<Msg>
  sub::invalidations<Msg>("auth") do(initial):
    Msg::Refresh { initial }

fn viewer() -> String
  match auth::current()
    Err: "Retry"
    Ok { value }:
      match value
        None: "Anonymous"
        Some { value }:
          let user = value.user_id
          match storage::persistent<String>("theme").get()
            Err: "Retry"
            Ok { value }: user + " " + (value ?? "light")

fn update(model: Model, msg: Msg) -> Model
  match model
    Pending: return model
    Viewer: void
  match msg
    Refresh { initial }:
      if initial:
        match auth::resume()
          Err: return Model::Viewer { text: "Retry" }
          Ok { value }:
            match value
              None: void
              Some { value }:
                match value
                  SignedIn: void
                  else: return Model::Pending { step: value }
      perform_latest<Msg>("viewer") do:
        Msg::Loaded { text: viewer() }
      Model::Viewer { text: "Loading" }
    Loaded { text }: Model::Viewer { text }

fn view(model: Model) -> Html
  match model
    Viewer { text }: <p>{text}</p>
    Pending: <p>Complete sign in</p>

pub fn restore(seed: String): (AppRuntime, auth::AuthClient, storage::PersistentRead) -> void
  run<Model, Msg>(init: () => Model::Viewer { text: seed }, update: update, view: view, subscriptions: subscriptions)
`);
  for (const isolation of [undefined, "worker"] as const) {
    const { win, container } = host();
    vi.stubGlobal("window", win);
    const auth = browserAuth();
    const db = memoryStorage();
    const requests: Array<(reply?: object) => void> = [];
    const fetch = vi.spyOn(win, "fetch").mockImplementation(
      () =>
        new Promise((resolve) => {
          requests.push((reply) => {
            const value = reply
              ? { $variant: "Some", value: reply }
              : { $variant: "None" };
            const result = JSON.stringify({ $variant: "Ok", value });
            resolve(
              new win.Response(JSON.stringify({ result }), {
                headers: { "Content-Type": "application/json" },
              }),
            );
          });
        }),
    );
    const next = async (index: number, action: string) => {
      await vi.waitFor(() => expect(requests).toHaveLength(index + 1));
      expect(fetch.mock.calls[index][0]).toBe("https://vx.test/auth/" + action);
      return requests[index];
    };
    container.innerHTML = "<p>Public</p>";
    const original = container.firstChild;
    const mismatch = vi.fn();
    const options = {
      container,
      program,
      isolation,
      grants: [...auth.grants, db.persistent[0]],
      invalidations: { auth },
    };
    let app = hydrateVxProgram({
      ...options,
      version: 1,
      seed: { version: 1, value: "Public" },
      onHydrationMismatch: mismatch,
    });
    try {
      await app.ready;
      const resume = await next(0, "resume");
      expect(mismatch).not.toHaveBeenCalled();
      expect(container.firstChild).toBe(original);
      expect(container.textContent).toBe("Public");
      resume();
      const expires_at_ms = String(Date.now() + 60_000);
      const session = { user_id: "Ada", expires_at_ms };
      (await next(1, "current"))(session);
      await vi.waitFor(() => expect(container.textContent).toBe("Ada light"));
      win.dispatchEvent(new win.Event("focus"));
      const stale = await next(2, "current");
      expect(container.textContent).toBe("Loading");
      auth.invalidate();
      const fresh = await next(3, "current");
      expect(fetch.mock.calls[2][1]?.signal?.aborted).toBe(true);
      fresh();
      await vi.waitFor(() => expect(container.textContent).toBe("Anonymous"));
      stale(session);
      await app.idle();
      expect(container.textContent).toBe("Anonymous");
      expect(app.stats().subscriptions).toBe(1);
      await shutdown(app);

      app = mountVxProgram({
        ...options,
        entryName: "restore",
        args: ["Public"],
      });
      await app.ready;
      (await next(4, "resume"))({
        $variant: "VerifyFactor",
        challenge: {
          id: "pending",
          methods: [{ $variant: "Totp" }],
          expires_at_ms,
        },
      });
      await app.idle();
      auth.invalidate();
      await Promise.resolve();
      await app.idle();
      expect(container.textContent).toBe("Complete sign in");
      expect(fetch).toHaveBeenCalledTimes(5);
      await shutdown(app);
    } finally {
      await app.dispose().finally(() => {
        auth.dispose();
        db.close();
        vi.unstubAllGlobals();
      });
    }
  }
}, 15_000);

it("gives the caller a validated step-up challenge without replaying the write", async () => {
  const program = await compile(`
use pkg::auth::AuthError
use std::json
use std::vx::all

@derive(Messages)
union Msg
  Export

fn update(model: String, msg: Msg) -> String
  match browser::ApiWrite::post("/api/export", "{}")
    Ok: "Saved"
    Err { error }:
      match json::decode<AuthError>(error)
        Ok { value: StepUpRequired { challenge } }: "Verify " + challenge.id
        else: "Denied"

fn view(model: String) -> Html
  <button on_click={() => Msg::export()}>{model}</button>

pub fn main(): (AppRuntime, browser::ApiWrite) -> void
  run(init: () => "Export", update: update, view: view)
`);
  const { win, container } = host();
  const body = JSON.stringify({
    $variant: "StepUpRequired",
    challenge: {
      id: "c2",
      methods: [{ $variant: "Passkey" }],
      expires_at_ms: String(Date.now() + 60_000),
    },
  });
  const fetch = vi
    .spyOn(win, "fetch")
    .mockResolvedValueOnce(
      new win.Response(body, {
        status: 403,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }),
    )
    .mockResolvedValueOnce(new win.Response(body, { status: 403 }));
  const app = mountVxProgram({
    program,
    container,
    services: ["api.write"],
    onForbidden: stepUpError,
  });
  await app.ready;
  const button = container.querySelector("button")!;
  button.click();
  await app.idle();
  expect(button.textContent).toBe("Verify c2");
  expect(fetch).toHaveBeenCalledTimes(1);
  button.click();
  await app.idle();
  expect(button.textContent).toBe("Denied");
  expect(fetch).toHaveBeenCalledTimes(2);
  await shutdown(app);
});

it("denies an indirect re-export of a colocated loader in the social browser build", async () => {
  const result = await sdk.compile({
    roots: { src },
    entryPath: "browser.voyd",
    source: "use src::bridge::fetch\npub fn main() -> i32 = 1",
    files: { bridge: "pub use src::pages::profile::server::load::fetch" },
    sourcePolicy: publicSources,
  });
  expect(result.success).toBe(false);
  expect(result.diagnostics).toMatchObject([
    {
      phase: "resolve",
      span: { file: expect.stringMatching(/bridge\.voyd$/) },
      message: expect.stringContaining("Server only."),
    },
  ]);
  expect(result.diagnostics[0].message).toContain(
    "src::browser -> src::bridge -> src::pages::profile::server::load",
  );
});

it.each([false, true])(
  "isolates social loaders and reconciles profile and media scopes, optimized=%s",
  async (optimize) => {
    const { server, browser, render, transport } = await buildSocial(
      sdk,
      optimize,
    );
    const marker = "vx_private_directory_97f3/";
    expect(Buffer.from(server.wasm).includes(marker)).toBe(true);
    expect(Buffer.from(browser.wasm).includes(marker)).toBe(false);
    const run = vi.spyOn(server, "run");
    const media = "/people/ada/media";
    const { html, seedData } = await render(media);
    expect(html).toContain("Photographer &amp; gardener, edition 1");
    expect(html).toContain("Photos by ada");
    expect(seedData).not.toContain(marker);
    expect(seedData).not.toMatch(/draft|following|listeners/);
    const { container, win, edit } = host();
    win.history.replaceState(null, "", media);
    container.innerHTML = html;
    const input = () => container.querySelector("input")!;
    const original = input();
    const clock = controlledClock();
    const mismatch = vi.fn();
    const app = hydrateVxProgram({
      container,
      program: browser,
      seed: seedData,
      version: 1,
      clock,
      grants: [transport],
      services: ["time.sleep", "routing"],
      onHydrationMismatch: mismatch,
    });
    const click = async (selector: string) => {
      container.querySelector<HTMLElement>(selector)!.click();
      await app.idle();
    };
    const visit = async (path: string) => {
      await click(`a[href="${path}"]`);
      await vi.waitFor(() => expect(win.location.pathname).toBe(path));
      await app.idle();
    };
    await app.idle();
    expect(mismatch).not.toHaveBeenCalled();
    expect(input()).toBe(original);
    expect(container.querySelector("#gallery input")).toBe(original);
    expect(run.mock.calls.map(([call]) => call.entryName)).toEqual([
      "request",
      "page",
    ]);
    await click("#follow");
    edit(input(), "draft");
    await vi.waitFor(() => expect(clock.waits).toHaveLength(1));
    await click("#refresh");
    await vi.waitFor(() =>
      expect(container.textContent).toContain("edition 2"),
    );
    expect(input().value).toBe("draft");
    expect(clock.waits[0].signal?.aborted).toBe(false);
    clock.waits[0].finish();
    await vi.waitFor(() =>
      expect(container.querySelector("#preview")!.textContent).toBe("draft"),
    );
    edit(input(), "obsolete");
    await vi.waitFor(() => expect(clock.waits).toHaveLength(2));
    await visit("/people/ada");
    expect(win.location.pathname).toBe("/people/ada");
    expect(container.textContent).toContain("Following");
    expect(input()).toBeNull();
    expect(clock.waits[1].signal?.aborted).toBe(true);
    await visit(media);
    clock.waits[1].finish();
    await app.idle();
    expect(input().value).toBe("");
    expect(container.querySelector("#preview")!.textContent).toBe("");
    await visit("/");
    const like = container.querySelector<HTMLButtonElement>("#like")!;
    like.click();
    like.click();
    await app.idle();
    expect(container.textContent).toContain("Likes: 2");
    await visit("/people/ada");
    expect(container.querySelector("#follow")!.textContent).toBe("Follow");
    await shutdown(app);
  },
  30000,
);

// One real starter build for the controlled network tests. Deliberately let
// aborted transports answer late so these also cover stale delivery.
let starterBuild: Promise<CompileSuccessResult<unknown>> | undefined;
async function starter() {
  if (!starterBuild) {
    starterBuild = sdk
      .compile({
        entryPath: join(
          import.meta.dirname,
          "../../../apps/cli/templates/vx-ssr/src/browser.voyd",
        ),
        sourcePolicy: publicSources,
      })
      .then((result) => {
        if (!result.success)
          throw new Error(JSON.stringify(result.diagnostics));
        return result;
      });
  }
  return starterBuild;
}

const home = {
  location: { path: "/", query: "", params: [] },
  entries: [
    { $variant: "src::pages::home::Data", headline: "Home", intro: "Tips" },
  ],
};
const profile = (bio: string) => ({
  location: { path: "/people/ada", query: "", params: [] },
  entries: [{ $variant: "src::pages::profile::Data", bio }],
});

it("keeps the starter editable during loads, ignores stale answers and retries history without pushes", async () => {
  const { win, container, edit } = host();
  const ada = "/people/ada";
  win.history.replaceState(null, "", ada);
  const push = vi.spyOn(win.history, "pushState");
  const loads: Array<{
    path: string;
    signal: AbortSignal;
    succeed(seed: ReturnType<typeof profile> | typeof home): void;
    fail(error: string): void;
  }> = [];
  const app = mountVxProgram({
    container,
    program: await starter(),
    entryName: "restore",
    args: [profile("Original")],
    services: ["routing"],
    grants: [
      grant.handler("app.pages.fetch", async (control, path: string) => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        loads.push({
          path,
          signal: control.signal,
          succeed: (value) => resolve({ $variant: "Ok", value }),
          fail: (error) => resolve({ $variant: "Err", error }),
        });
        return control.resume(await promise);
      }),
    ],
  });
  const input = () => container.querySelector("input")!;
  const click = (selector: string) =>
    container.querySelector<HTMLElement>(selector)!.click();
  const pop = (path: string) => {
    win.history.replaceState(null, "", path);
    win.dispatchEvent(new win.PopStateEvent("popstate"));
  };
  const expectLoad = async (count: number, path: string) => {
    await vi.waitFor(() => expect(loads).toHaveLength(count));
    expect(loads[count - 1].path).toBe(path);
    expect(container.textContent).toContain("Loading " + path);
  };
  const visible = (text: string) =>
    vi.waitFor(() => expect(container.textContent).toContain(text));
  await app.idle();
  expect(loads).toHaveLength(0);
  click("button");
  await expectLoad(1, ada);
  const field = input();
  edit(field, "while refreshing");
  await app.idle();
  expect(field.getAttribute("value")).toBe("while refreshing");
  click("button");
  await expectLoad(2, ada);
  expect(loads[0].signal.aborted).toBe(true);
  loads[1].succeed(profile("New bio"));
  await visible("New bio");
  loads[0].fail("Obsolete failure");
  await app.idle();
  expect(input()).toBe(field);
  expect(input().value).toBe("while refreshing");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(push).not.toHaveBeenCalled();

  click('a[href="/"]');
  await expectLoad(3, "/");
  edit(input(), "while navigating");
  await app.idle();
  expect(win.location.pathname).toBe(ada);
  loads[2].fail("Offline");
  await visible("Offline");
  expect(input().value).toBe("while navigating");
  expect(push).not.toHaveBeenCalled();
  click('[role="alert"] a');
  await expectLoad(4, "/");
  loads[3].succeed(home);
  await visible("Get a tip");
  await app.idle();
  expect(win.location.pathname).toBe("/");
  expect(push).toHaveBeenCalledTimes(1);
  expect(loads).toHaveLength(4);

  pop(ada);
  await expectLoad(5, ada);
  pop("/");
  await app.idle();
  expect(loads[4].signal.aborted).toBe(true);
  loads[4].succeed(profile("Obsolete success"));
  await app.idle();
  expect(container.textContent).toContain("Get a tip");
  expect(container.textContent).not.toContain("Loading");
  pop(ada);
  await expectLoad(6, ada);
  loads[5].fail("History failed");
  await visible("History failed");
  click("button");
  await expectLoad(7, ada);
  loads[6].succeed(profile("Recovered"));
  await visible("Recovered");
  expect(input().value).toBe("");
  expect(push).toHaveBeenCalledTimes(1);
  await shutdown(app);
}, 15000);

async function tipStarter(write: boolean) {
  const { win, container } = host();
  const onUnauthorized = vi.fn();
  const requests: Array<(body: string, status?: number) => void> = [];
  const fetch = vi.spyOn(win, "fetch").mockImplementation(
    () =>
      new Promise((resolve) => {
        requests.push((body, status = 200) =>
          resolve(new win.Response(body, { status })),
        );
      }),
  );
  const app = mountVxProgram({
    container,
    program: await starter(),
    entryName: "restore",
    args: [home],
    onUnauthorized,
    services: write
      ? ["routing", "api.read", "api.write"]
      : ["routing", "api.read"],
    grants: [
      grant.handler("app.pages.fetch", (control, path: string) =>
        control.resume({
          $variant: "Ok",
          value: path === "/" ? home : profile("Profile"),
        }),
      ),
    ],
  });
  await app.idle();
  const save = () => container.querySelector<HTMLButtonElement>("#save")!;
  const ask = () =>
    container.querySelector<HTMLButtonElement>("section button")!.click();
  const next = async (count: number) => {
    await vi.waitFor(() => expect(requests).toHaveLength(count));
    return requests[count - 1];
  };
  ask();
  const first = await next(1);
  // The page remains mounted even while it has no event listeners.
  expect(container.querySelector("section button")).toBeNull();
  first(JSON.stringify({ text: "First", saved: false }));
  await vi.waitFor(() => expect(save().textContent).toBe("Save tip"));
  return { container, app, ask, save, next, fetch, onUnauthorized };
}

it("confirms an optimistic save, rejects stale reads and rolls back HTTP and decoding errors", async () => {
  const { container, app, ask, save, next, fetch, onUnauthorized } =
    await tipStarter(true);
  ask();
  const stale = await next(2);
  save().click();
  const confirm = await next(3);
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(fetch.mock.calls[2]).toMatchObject([
    "https://vx.test/api/tips/1",
    {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body: '{"saved":true}',
      headers: { "Content-Type": "application/json", "X-Voyd-CSRF": "1" },
    },
  ]);
  expect(save().getAttribute("aria-pressed")).toBe("true");
  expect(save().disabled).toBe(true);
  expect(container.textContent).toContain("Saving…");
  confirm(JSON.stringify({ text: "Confirmed", saved: true }));
  await vi.waitFor(() => expect(save().disabled).toBe(false));
  stale(JSON.stringify({ text: "Stale", saved: false }));
  await app.idle();
  expect(container.textContent).toContain("Confirmed");
  expect(save().textContent).toBe("Saved");
  for (const [count, status, problem] of [
    [4, 403, "403"],
    [5, 200, "Unexpected API response"],
    [6, 401, "401"],
  ] as const) {
    save().click();
    const fail = await next(count);
    expect(save().getAttribute("aria-pressed")).toBe("false");
    fail("{}", status);
    await vi.waitFor(() => expect(container.textContent).toContain(problem));
    expect(save().textContent).toBe("Saved");
    expect(save().disabled).toBe(false);
    expect(onUnauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  }
  ask();
  const recheck = await next(7);
  expect(fetch.mock.calls[6][1]).toMatchObject({
    method: "GET",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  expect(fetch.mock.calls[6][1]?.headers).not.toHaveProperty("X-Voyd-CSRF");
  recheck(JSON.stringify({ text: "Revalidated", saved: false }));
  await vi.waitFor(() =>
    expect(container.textContent).toContain("Revalidated"),
  );
  expect(save().textContent).toBe("Save tip");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await shutdown(app);
});

it("denies tip writes when only api.read was granted", async () => {
  const { app, save, fetch } = await tipStarter(false);
  save().click();
  await expect(app.outcome).rejects.toThrow(/ApiWrite|api_write/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("retires a pending save when its page leaves, even if the same page reopens", async () => {
  const { container, app, save, next, fetch } = await tipStarter(true);
  save().click();
  const late = await next(2);
  container.querySelector<HTMLElement>('a[href="/people/ada"]')!.click();
  await vi.waitFor(() => expect(container.querySelector("input")).toBeTruthy());
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  container.querySelector<HTMLElement>('a[href="/"]')!.click();
  await vi.waitFor(() => expect(container.textContent).toContain("Get a tip"));
  late(JSON.stringify({ text: "Retired", saved: true }));
  await app.idle();
  expect(container.querySelector("#save")).toBeNull();
  await shutdown(app);
});

it("keeps keyed children through reorder and gives a reopened editor a fresh lifetime", async () => {
  const program = await example("editors");
  const { container, edit } = host();
  const clock = controlledClock();
  const app = mountVxProgram({
    container,
    program,
    services: ["time.sleep"],
    clock,
  });
  await app.ready;
  const [reverse, toggle] = Array.from(container.querySelectorAll("button"));
  const [a, b] = Array.from(container.querySelectorAll("input"));
  edit(a, "first");
  edit(b, "second");
  reverse.click();
  await app.idle();
  await vi.waitFor(() => expect(clock.waits).toHaveLength(2));
  expect(container.querySelector("input")).toBe(b);
  expect(a.value).toBe("first");
  expect(b.value).toBe("second");
  expect(clock.waits.map((wait) => wait.signal?.aborted)).toEqual([
    false,
    false,
  ]);
  // All three events were captured on the same frame. The old A must
  // not be allowed to write into a new A, even if its key is identical.
  toggle.click();
  toggle.click();
  edit(a, "obsolete");
  await app.idle();
  expect(clock.waits[0].signal?.aborted).toBe(true);
  expect(clock.waits[1].signal?.aborted).toBe(false);
  expect(container.querySelector("input")).not.toBe(a);
  expect(container.querySelector("input")!.value).toBe("");
  clock.waits.forEach((wait) => wait.finish());
  await vi.waitFor(() =>
    expect(container.querySelectorAll("p")[1].textContent).toBe("second"),
  );
  expect(container.querySelector("p")!.textContent).toBe("");
  expect(app.stats().retainedFrames).toBe(1);
  await shutdown(app);
});

it("reuses an interval through ticks and applies focus after committing the enabled button", async () => {
  const program = await example("timer");
  const { container, win } = host();
  const interval = vi.spyOn(win, "setInterval");
  const clear = vi.spyOn(win, "clearInterval");
  const app = mountVxProgram({
    container,
    program,
    services: ["timers", "document"],
  });
  await app.ready;
  const [start, pause] = Array.from(container.querySelectorAll("button"));
  start.click();
  await app.idle();
  expect(interval).toHaveBeenCalledTimes(1);
  const tick = interval.mock.calls[0][0] as () => void;
  tick();
  tick();
  tick();
  await app.idle();
  expect(container.textContent).toContain("Ticks: 3");
  expect(interval).toHaveBeenCalledTimes(1);
  pause.click();
  await app.idle();
  await vi.waitFor(() =>
    expect(container.ownerDocument.activeElement).toBe(start),
  );
  expect(clear).toHaveBeenCalledTimes(1);
  expect(app.stats().subscriptions).toBe(0);
  await shutdown(app);
});

const effects = `
use std::vx::all

fn save(work: fn(): (open) -> i32): (schedule::Task<i32>, open) -> void
  perform_latest<i32>("save", work)

fn init() -> i32 = 0
fn update(count: i32, msg: i32) -> i32
  if msg == -6:
    return count * 10
  if msg == -1:
    perform<i32>() do:
      panic("child failed")
  if msg == -2:
    after_render() do:
      print("must not start")
    return -2
  if msg == -3:
    dispatch<i32>(10)
  if msg == -5:
    return -5
  if msg == -4:
    save() do:
      print("superseded")
      1
    save() do:
      print("saved")
      42
    perform_latest<i32>("preview") do:
      print("cancelled")
      10
    cancel_latest("preview")
  if msg < 0: count else: count + msg

fn multiple(): (messages::Post<String>, messages::Post<i32>) -> void
  messages::post<String>("a")
  messages::post<i32>(-6)
  messages::post<String>("bb")

fn view(count: i32) -> Html
  if count == -5:
    return <button click_options={event::options(prevent_default: true)}>Unbound</button>
  if count == -2:
    return <a href="javascript:invalid">Invalid</a>
  <section>
    <p>{count}</p>
    <button on_click={() => messages::post<i32>(1)}>Count</button>
    <button on_click={() => messages::post<i32>(-1)}>Crash</button>
    <button on_click={() => messages::post<i32>(-2)}>Reject</button>
    <button on_click={() => messages::post<i32>(-3)}>Dispatch</button>
    <button on_click={() => messages::post<i32>(-4)}>Save</button>
    <button on_click={() => messages::post<i32>(-5)} on_keydown={(e) => messages::post<i32>(e.key.byte_len())}
      keydown_options={event::options(prevent_default: true)}>Reject options</button>
    <button on_click={() => void}>Skip</button>
    {map_view<String, i32>(<button on_click={() => multiple()}>Batch</button>, (text) => text.byte_len())}
  </section>

pub fn main(): (AppRuntime, output::Output) -> void
  run(init: init, update: update, view: view)
`;
let effectful: Promise<CompileSuccessResult<unknown>> | undefined;
const fixture = () => (effectful ??= compile(effects));

it("skips empty events and presents one frame for ordered child and parent posts", async () => {
  const { container } = host();
  const app = mountVxProgram({
    container,
    program: await fixture(),
    grants: [grant.output(() => {})],
  });
  await app.ready;
  const buttons = container.querySelectorAll("button");
  buttons[6].click();
  buttons[7].click();
  await vi.waitFor(() =>
    expect(container.querySelector("p")!.textContent).toBe("12"),
  );
  await app.idle();
  expect(app.stats()).toMatchObject({ frame: 2, retainedFrames: 1, queued: 0 });
  await shutdown(app);
});

it("delivers discrete events and scheduled messages once and releases old handlers", async () => {
  const program = await fixture();
  const { container } = host();
  for (let mount = 0; mount < 3; mount++) {
    const app = mountVxProgram({
      container,
      program,
      grants: [grant.output(() => {})],
    });
    await app.ready;
    const buttons = container.querySelectorAll("button");
    for (let i = 0; i < 20; i++) buttons[0].click();
    buttons[3].click();
    await vi.waitFor(() =>
      expect(container.querySelector("p")!.textContent).toBe("30"),
    );
    await app.idle();
    expect(app.stats()).toMatchObject({
      frame: 23,
      retainedFrames: 1,
      queued: 0,
      listeners: 9,
    });
    await shutdown(app);
    buttons[0].click();
  }
});

it("skips work superseded or cancelled before the same frame commits", async () => {
  const program = await fixture();
  const { container } = host();
  const writes: string[] = [];
  const app = mountVxProgram({
    container,
    program,
    grants: [
      grant.output((line) => {
        writes.push(line);
      }),
    ],
  });
  await app.ready;
  container.querySelectorAll("button")[4].click();
  await vi.waitFor(() =>
    expect(container.querySelector("p")!.textContent).toBe("42"),
  );
  await app.idle();
  expect(writes).toEqual(["saved\n"]);
  expect(app.stats()).toMatchObject({ frame: 3, retainedFrames: 1 });
  await shutdown(app);
});

it("reports child panics and never releases a rejected frame's work", async () => {
  const program = await fixture();
  for (const [index, message] of [
    [1, /child failed/],
    [2, /unsupported link protocol/],
    [5, /Event options require on_click/],
  ] as const) {
    const { win, container } = host();
    const write = vi.fn();
    const app = mountVxProgram({
      container,
      program,
      grants: [grant.output(write)],
    });
    await app.ready;
    const button = container.querySelectorAll("button")[index];
    // Options on a different handler must leave click defaults untouched.
    const click = new win.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    button.dispatchEvent(click as unknown as Event);
    expect(click.defaultPrevented).toBe(false);
    await expect(app.outcome).rejects.toThrow(message);
    expect(write).not.toHaveBeenCalled();
    expect(container.querySelector("p")?.textContent).toBe("0");
    expect(app.stats()).toMatchObject({
      activeTasks: 0,
      pendingContinuations: 0,
      listeners: 0,
    });
  }
});

it("fails closed on queue overflow, missing service grants and worker deadlines", async () => {
  const program = await fixture();
  const { container } = host();
  const app = mountVxProgram({
    program,
    container,
    grants: [grant.output(() => {})],
    capacity: 1,
  });
  await app.idle();
  const button = container.querySelector("button")!;
  for (let i = 0; i < 5; i++) button.click();
  await expect(app.outcome).rejects.toThrow(/overflow/);
  expect(app.stats().listeners).toBe(0);
  const timer = await example("timer");
  const denied = mountVxProgram({ program: timer, container });
  await denied.ready;
  container.querySelector("button")!.click();
  await expect(denied.outcome).rejects.toThrow(/requires timers/);
  expect(denied.stats().subscriptions).toBe(0);
  const limited = mountVxProgram({
    program,
    container,
    isolation: "worker",
    limits: { timeoutMs: 150 },
    grants: [grant.output(() => {})],
  });
  await expect(limited.outcome).rejects.toThrow(/timeoutMs/);
  expect(limited.stats().listeners).toBe(0);
});
