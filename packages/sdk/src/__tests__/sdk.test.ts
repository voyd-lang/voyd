import { expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createSdk,
  formatVoydStack,
  type CompileResult,
  type TestEvent,
} from "@voyd-lang/sdk";
import { createSdk as createBrowserSdk } from "@voyd-lang/sdk/browser";

const success = (result: CompileResult) => {
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
};

it("runs the same emitted module in a fresh host through both SDK entry points", async () => {
  const sdk = createSdk();
  const browser = createBrowserSdk();
  const result = success(
    await browser.compile({
      files: {
        "main.voyd":
          "use pkg::math::twice\npub fn next(n: i32) -> i32 = twice(n) + 1",
        "vendor/math/src/pkg.voyd": "pub fn twice(n: i32) -> i32 = n * 2",
      },
      pkgDirs: ["vendor"],
      emitWasmText: true,
      optimize: true,
    }),
  );
  expect(result.wasmText).toMatch(/export "next"/);
  const request = { entryName: "next", args: [20] };
  await expect(result.run<number>(request)).resolves.toBe(41);
  await expect(sdk.run({ ...request, wasm: result.wasm })).resolves.toBe(41);
  await expect(result.runManaged(request).outcome).resolves.toBe(41);
  await expect(result.measure(request)).rejects.toThrow(/instrument/);
});

it.each([false, true])(
  "exposes every entry alias through Wasm and the SDK (optimize %s)",
  async (optimize) => {
    const result = success(
      await createSdk().compile({
        optimize,
        instrument: true,
        source: `mod inner
  pub fn answer() -> i32 = 42
pub use self::inner::answer as first
pub use self::inner::answer as second
pub use std::path::basename as base_name
pub fn '$status'() -> i32 = 42
pub fn '$entry.0'() -> i32 = 7
pub fn '$metric.liveFrames'() -> i32 = 42`,
      }),
    );
    const entries = WebAssembly.Module.exports(
      new WebAssembly.Module(Uint8Array.from(result.wasm)),
    );
    expect(
      entries
        .filter((item) => !item.name.startsWith("$"))
        .map((item) => item.name)
        .sort(),
    ).toEqual(["base_name", "first", "second"]);
    await expect(result.run({ entryName: "$entry.0" })).resolves.toBe(7);
    for (const entryName of [
      "first",
      "second",
      "$status",
      "$metric.liveFrames",
    ]) {
      await expect(result.run({ entryName })).resolves.toBe(42);
    }
    await expect(
      result.run({ entryName: "base_name", args: ["a/file.voyd"] }),
    ).resolves.toBe("file.voyd");
  },
);

it.each([false, true])(
  "maps a panic and its callers to the compiled source graph (optimize %s)",
  async (optimize) => {
    const result = success(
      await createSdk().compile({
        optimize,
        files: {
          "main.voyd":
            "use src::inner::load\npub fn main() -> i32\n  let amount = load(43)\n  amount + 1",
          "inner.voyd":
            "fn invert(v: i32) -> i32\r\n  128 / v\r\npub fn load(n: i32) -> i32\r\n  invert(n - 43) + 1",
        },
      }),
    );
    const error = await result
      .run({ entryName: "main" })
      .catch((cause: Error) => cause);
    expect(error).toBeInstanceOf(Error);
    const failure = error as Error;
    const raw = failure.stack;
    const stack = formatVoydStack(failure, result.wasm);
    expect(stack).toContain("Integer division by zero");
    expect(stack).toMatch(/at src::inner::invert \(.*inner\.voyd:2:3\)/);
    expect(stack).toMatch(/at src::inner::load \(.*inner\.voyd:4:3\)/);
    expect(stack).toMatch(/at src::main::main \(.*main\.voyd:3:16\)/);
    const module = new WebAssembly.Module(Uint8Array.from(result.wasm));
    expect(formatVoydStack(failure, module)).toBe(stack);
    expect(formatVoydStack(failure, new Uint8Array())).toBe(raw);
    expect(failure.stack).toBe(raw);
  },
);

it("resolves effect metadata using complete label segments and grants by stable ID", async () => {
  const program = success(
    await createSdk().compile({
      source: `pub fn main(): output::Output -> void
  print("hello")`,
    }),
  );
  const { findUniqueOpByLabelSuffix } = program.effects;
  const operation = findUniqueOpByLabelSuffix("write");
  expect(operation.id).toBe("voyd.std.output.write");
  expect(findUniqueOpByLabelSuffix("Output::write")).toBe(operation);
  expect(() => findUniqueOpByLabelSuffix("rite")).toThrow(/found 0/);
  const lines: string[] = [];
  await program.run({
    entryName: "main",
    handlers: {
      [operation.id](control, text) {
        lines.push(text);
        return control.tail();
      },
    },
  });
  expect(lines).toEqual(["hello\n"]);
});

it("retains failing assertion spans and reports filtered tests in order", async () => {
  const source = `use src::helper::is_valid

test "selected failure":
  assert(false)

test "excluded":
  assert(false)

test "selected success":
  assert(is_valid())`;
  const files = {
    helper: `pub fn is_valid() -> bool = true
test "selected child":
  assert(is_valid())`,
  };
  const sdk = createSdk();
  const options = { source, files, includeTests: true, optimize: true };
  const result = success(await sdk.compile(options));
  const events: TestEvent[] = [];
  const summary = await result.runTests({
    filter: (test) => test.title.startsWith("selected"),
    reporter: {
      onEvent(event) {
        events.push(event);
      },
    },
  });
  expect(summary).toMatchObject({ total: 2, failed: 1, passed: 1 });
  expect(summary.results[0]).toMatchObject({
    test: { title: "selected failure" },
    error: {
      name: "VoydPanic",
      span: { start: source.indexOf("assert(false)") },
    },
  });
  expect(events.map(({ type }) => type)).toEqual([
    "discovery:complete",
    "test:start",
    "test:result",
    "test:start",
    "test:result",
    "run:complete",
  ]);
  const expanded = success(await sdk.compile({ ...options, testScope: "all" }));
  expect(expanded.tests.map((test) => test.title)).toEqual([
    "selected failure",
    "excluded",
    "selected success",
    "selected child",
  ]);
});

it("invalidates a warm module when a file appears, changes, or disappears", async () => {
  const sdk = createSdk();
  const source = "use src::util::read\npub fn main() -> i32 = read()";
  const compile = (value?: number) =>
    sdk.compile({
      source,
      files:
        value === undefined ? {} : { util: `pub fn read() -> i32 = ${value}` },
    });
  expect((await compile()).success).toBe(false);
  const first = success(await compile(1));
  // A consumer inspecting the parse tree cannot corrupt the cached program.
  const entry = Object.keys(first.analysis.modules).find((file) =>
    file.endsWith("/main.voyd"),
  )!;
  expect(() => first.analysis.modules[entry]!.declarations.pop()).toThrow();
  const second = success(await compile(2));
  await expect(first.run({ entryName: "main" })).resolves.toBe(1);
  await expect(second.run({ entryName: "main" })).resolves.toBe(2);
  first.wasm.fill(0);
  await expect(first.run({ entryName: "main" })).resolves.toBe(1);
  const fresh = success(await compile(1));
  await expect(fresh.run({ entryName: "main" })).resolves.toBe(1);
  expect((await compile()).success).toBe(false);
});

it("keeps cold and warm builds aligned after private body, public row and field edits", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-cache-"));
  const entryPath = path.join(dir, "src", "main.voyd");
  const dep = path.join(dir, "vendor", "prices", "src");
  const sdk = createSdk();
  const compile = async (compiler: ReturnType<typeof createSdk>) => {
    const result = await compiler.compile({
      entryPath,
      pkgDirs: ["../vendor"],
    });
    if (!result.success) return { diagnostics: result.diagnostics };
    return {
      diagnostics: result.diagnostics,
      value: await result.run({ entryName: "main" }),
      exports: result.artifact.exports,
    };
  };
  const check = async (source: string) => {
    await writeFile(path.join(dep, "catalog.voyd"), source);
    const warm = await compile(sdk);
    expect(warm).toEqual(await compile(createSdk({ compilerCache: "none" })));
    return warm;
  };
  try {
    await mkdir(path.dirname(entryPath));
    await mkdir(dep, { recursive: true });
    await writeFile(
      entryPath,
      "use pkg::prices::read\npub fn main(): () -> i32 = read().price",
    );
    await writeFile(
      path.join(dep, "pkg.voyd"),
      "pub use self::catalog::{ Entry, Rates, read }",
    );
    const catalog = `pub object Entry { pub price: i32 }
pub trait Rates
  fn current(self) -> i32
fn amount() = 12
pub fn read() -> Entry = Entry { price: amount() }`;
    await expect(check(catalog)).resolves.toMatchObject({ value: 12 });
    await expect(check(catalog.replace("12", "17"))).resolves.toMatchObject({
      value: 17,
    });
    const row = catalog
      .replace("read()", "read(): Rates")
      .replace("price: amount()", "price: Rates::current()");
    const changedRow = await check(row);
    expect(changedRow.diagnostics).toMatchObject([
      {
        code: "effect",
        span: { file: entryPath.replaceAll("\\", "/") },
      },
    ]);
    const changedField = await check(catalog.replaceAll("price", "total"));
    expect(changedField.diagnostics).toMatchObject([
      {
        code: "type",
        span: { file: entryPath.replaceAll("\\", "/") },
      },
    ]);
    await expect(check(catalog)).resolves.toMatchObject({ value: 12 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
