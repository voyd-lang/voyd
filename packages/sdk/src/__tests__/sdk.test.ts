import { beforeAll, describe, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createSdk,
  createDeterministicRuntime,
  defineCapability,
  defineOperation,
  grant,
  generateBindings,
  ExecutionLimitError,
  CancelledRunError,
  Output,
  UnhandledCapabilityError,
  type CompileSuccessResult,
  type Grant,
  formatVoydStack,
  type CompileResult,
  type SourcePolicy,
  type TestEvent,
} from "@voyd-lang/sdk";
import { captureWasmFailure } from "../../../../scripts/testing/wasm-stack.js";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { createSdk as createBrowserSdk } from "@voyd-lang/sdk/browser";
import { unpackDeclarations } from "../selfhost/declaration-index.js";
import { relocateRelease } from "../selfhost/relocate-release.js";
import {
  analyze,
  createAnalysisSession,
  parse,
  ParseError,
  type AnalysisOptions,
} from "@voyd-lang/sdk/analysis";

const success = (result: CompileResult) => {
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
};

it("rejects incomplete or invalid declaration index rows", () => {
  const strings = Array<string>(7).fill("entry");
  const read = (...bytes: number[]) =>
    unpackDeclarations({ strings, rows: Uint8Array.from(bytes) });
  expect(() => read(2, 1)).toThrow("declaration span");
  expect(() => read(1, 3, 1, 3, 2)).toThrow("declaration flag");
  expect(() => read(1, 3, 1, 3, 0, 128)).toThrow("u32");
  expect(() => read(1, 3, 1, 3, 0, 1, 0)).toThrow("Trailing declaration data");
  strings.pop();
  expect(() => read()).toThrow("Incomplete declaration strings");
});

it("keeps VX out of std, and the application runtime out of static pages", () => {
  const imports = (path: string) => {
    const result = analyze({
      source: `use ${path}\npub fn main() -> i32 = 42`,
    });
    expect(result.diagnostics).toEqual([]);
    return Object.keys(result.modules).filter((name) =>
      name.startsWith("pkg::vx"),
    );
  };
  expect(imports("std::all")).toEqual([]);
  expect(imports("pkg::vx::tree::Html")).toEqual(["pkg::vx::tree"]);
  const page = imports("pkg::vx::static::all");
  expect(page).toContain("pkg::vx::render");
  expect(page).toContain("pkg::vx::url");
  for (const name of ["app", "tasks", "browser", "canvas", "wire", "ssr"])
    expect(page).not.toContain("pkg::vx::" + name);
});

it("loads the raw storage contract without opting into codecs", () => {
  const { diagnostics, modules } = analyze({
    source: `use std::storage::raw::{ PersistentRead, StoreError }
pub fn theme(): PersistentRead -> Result<Optional<String>, StoreError>
  PersistentRead::get("theme")`,
  });
  expect(diagnostics).toEqual([]);
  expect(modules).toHaveProperty("std::storage::raw");
  for (const name of ["storage", "json", "msgpack"])
    expect(modules).not.toHaveProperty("std::" + name);
});

describe("synchronous editor sessions", () => {
  const entryPath = "/src/main.voyd";
  const source = "use pkg::prices::read\npub fn main() -> i32 = read()";
  const packageFile = "/vendor/pkg.voyd";
  const original = "pub fn read() -> i32 = 42";
  const overlay = (dependency?: string): AnalysisOptions => ({
    entryPath,
    sourceRoot: "/src",
    source,
    resolvePackage: (name) => (name === "prices" ? "/vendor" : undefined),
    readFile: (file) => (file === packageFile ? dependency : undefined),
  });

  it("invalidates derived members after a template or target edit", () => {
    const session = createAnalysisSession();
    const template = `pub derive Tags for union T
  impl T
    each V in T.variants:
      fn $snake_case(V.name)() -> String = $V.name`;
    const source = `use src::tags::Tags
@derive(Tags)
union Event
  Saved
  End
pub fn main() -> String = Event::saved()`;
    for (const [lib, target, ok] of [
      [template, source, true],
      [template.replace("$V.name", "42"), source, false],
      [template, source, true],
      [template, source.replace("Saved", "Added"), false],
      [
        template,
        source.replace("Saved", "Added").replace("saved()", "added()"),
        true,
      ],
    ] as const) {
      const options = {
        entryPath,
        files: { [entryPath]: target, "/src/tags.voyd": lib },
      };
      const result = session.analyze(options);
      expect(result.diagnostics.length === 0).toBe(ok);
      expect(result).toEqual(analyze(options));
    }
  });

  it("revalidates reader results, including disappeared and newly available sources", () => {
    const session = createAnalysisSession();
    const first = session.analyze(overlay(original));
    expect(first.diagnostics).toEqual([]);
    expect(Object.isFrozen(first.modules[entryPath]?.definitions)).toBe(true);
    const revised = original.replace("42", "17");
    for (const dependency of [
      revised,
      original + "0",
      undefined,
      original.replace("42", "true"),
      original,
    ]) {
      const options = overlay(dependency);
      const result = session.analyze(options);
      expect(result).toEqual(analyze(options));
      if (dependency === revised)
        expect(session.stats()).toMatchObject({
          parsed: 1,
          checkedBodies: 1,
          reusedBodies: 1,
        });
      if (!dependency) expect(result.diagnostics[0]?.phase).toBe("resolve");
    }
    expect(first.sources[packageFile]).toBe(original);
    session.clear();
    expect(session.stats()).toBeUndefined();
  });

  it("keeps prior effect rows immutable when a written row appears or disappears", () => {
    const session = createAnalysisSession();
    const check = (row: string) => {
      const options = {
        entryPath,
        source: [
          "fn first() -> i32 = 1",
          `fn write()${row} -> void = print("hello")`,
          "fn last() -> i32 = 0",
        ].join("\n"),
      };
      const result = session.analyze(options);
      expect(result).toEqual(analyze(options));
      return result;
    };
    const prior = check("");
    const first = prior.modules[entryPath]!.declarations[0]!;
    expect(prior.inferredEffects[0]!.span).toBe(first.span);
    expect(Object.isFrozen(first.params)).toBe(true);
    expect(Object.isFrozen(first.declarations)).toBe(true);
    expect(Object.isFrozen(prior.inferredEffects[0]!.effects)).toBe(true);
    const missing = check(": ()");
    expect(missing.effectAdditions).toHaveLength(1);
    expect(missing.inferredEffects).toHaveLength(2);
    const fixed = check(": (output::Output)");
    expect(fixed.effectAdditions).toEqual([]);
    expect(fixed.inferredEffects).toHaveLength(2);
    expect(check("")).toEqual(prior);
    expect(prior.inferredEffects).toHaveLength(3);
  });

  it("keeps nested queries isolated and recovers after a reader fails", () => {
    const session = createAnalysisSession();
    const options = overlay(original);
    const inner = { entryPath, source: "fn independent() = false" };
    const outer = session.analyze({
      ...options,
      readFile(file) {
        if (file === packageFile)
          expect(session.analyze(inner)).toEqual(analyze(inner));
        return options.readFile!(file);
      },
    });
    expect(outer).toEqual(analyze(options));
    expect(session.analyze(inner)).toEqual(analyze(inner));
    expect(() =>
      session.analyze({
        ...options,
        readFile() {
          throw new Error("closed overlay");
        },
      }),
    ).toThrow("closed overlay");
    expect(session.stats()).toBeUndefined();
    expect(session.analyze(options)).toEqual(outer);
  });

  it("reuses closed modules across positional renames and transient errors", () => {
    const session = createAnalysisSession();
    const helper = "/src/helper.voyd";
    const profiles = "/src/profiles.voyd";
    const caller = [
      "use src::profiles::{ find, last }",
      "use src::helper::twice",
      "pub fn main() -> i32 = twice(find(3, 4) + last())",
    ].join("\n");
    const before = [
      "pub fn find(user: i32, offset: i32) -> i32 = user + offset",
      "pub fn last() -> i32 = 3",
    ].join("\n");
    const after = before.replaceAll("user", "user_id");
    const twice = "pub fn twice(n: i32) -> i32 = n * 2";
    const check = (text: string, other = twice) => {
      const options = {
        entryPath,
        files: { [entryPath]: caller, [profiles]: text, [helper]: other },
      };
      const result = session.analyze(options);
      expect(result).toEqual(analyze(options));
      return result;
    };
    const first = check(before);
    expect(first.diagnostics).toEqual([]);
    const renamed = check(after);
    expect(session.stats()).toMatchObject({
      reusedSignatures: 4,
      checkedBodies: 2,
      reusedBodies: 2,
    });
    expect(renamed.modules[helper]).toBe(first.modules[helper]);
    // A failed edit can move the next function and its callers' targets.
    // The parser can advance beyond the last successful semantic snapshot.
    for (const value of ["false", "missing", "missing_again"]) {
      const broken = check(after.replace("+ offset", "+ " + value));
      expect(broken.diagnostics.length).toBeGreaterThan(0);
      expect(broken.modules[helper]).toBe(first.modules[helper]);
    }
    const partial = check(after.replace("user_id + offset", "user_id."));
    expect(partial.diagnostics[0]?.phase).toBe("parse");
    expect(partial.modules[profiles]?.declarations.map((d) => d.name)).toEqual([
      "find",
      "last",
    ]);
    expect(session.stats()?.reusedSignatures).toBe(4);
    expect(check(after).diagnostics).toEqual([]);
    expect(session.stats()).toMatchObject({
      checkedBodies: 0,
      reusedBodies: 4,
    });
    // A local delta in the previously retained file must keep its parameter.
    check(after, twice.replace("* 2", "* 3"));
    const duplicate = check(before.replaceAll("user", "offset"));
    expect(duplicate.diagnostics[0]?.message).toContain("Duplicate parameter");
    expect(session.stats()?.reusedSignatures).toBe(0);
    check(before.replace("user: i32", "{ user: i32 }"));
    expect(session.stats()?.reusedSignatures).toBe(0);
    check(before);
    // The final declaration can stretch without moving any call target.
    // Replace its local frame, then force replay with a different use count.
    const longer = twice.replaceAll(/\bn\b/g, "number");
    const local = check(before, longer);
    expect(local.diagnostics).toEqual([]);
    expect(session.stats()).toMatchObject({
      checkedBodies: 1,
      reusedBodies: 3,
    });
    check(before, longer.replace("number * 2", "number + number"));
    check(before, longer.replace("number * 2", "missing(number)"));
    check(before, longer);
    expect(first.sources[profiles]).toBe(before);
  });

  it("reuses a caller when a changed file starts with an unchanged import", () => {
    const session = createAnalysisSession();
    const prices = "/src/prices.voyd";
    const first = "pub fn price(item: Item) -> i32 = item.cost";
    const second = "pub fn twice(item: Item) -> i32 = item.cost";
    const check = (revision: number, padding = "") => {
      const options = {
        entryPath,
        files: {
          [entryPath]: [
            "use src::prices::{ base, price, twice }",
            "use src::items::Item",
            "pub fn main(item: Item) -> i32 = base() + price(item) + twice(item)",
          ].join("\n"),
          "/src/items.voyd": "pub obj Item { cost: i32 }",
          [prices]: [
            "use src::items::Item",
            `/// revision ${revision}`,
            `pub fn base() -> i32 = ${revision}`,
            padding + first,
            second,
          ].join("\n"),
        },
      };
      const result = session.analyze(options);
      expect(result.diagnostics).toEqual([]);
      expect(result).toEqual(analyze(options));
    };
    check(0);
    check(1);
    expect(session.stats()).toMatchObject({
      checkedBodies: 1,
      reusedBodies: 3,
    });
    check(22);
    expect(session.stats()).toMatchObject({
      reusedSignatures: 4,
      checkedBodies: 3,
      reusedBodies: 1,
    });
    // The first reader now occupies the second reader's old frame.
    check(22, "\n".repeat(first.length + 1));
    check(22);
    check(0);
  });

  it("refreshes shifted targets while retaining unrelated checked references", () => {
    const session = createAnalysisSession();
    const profiles = "/src/profiles.voyd";
    const prices = "/src/prices.voyd";
    const original = [
      "pub obj User { score: i32 }",
      "fn find(user: User) -> i32 = user.score",
      "pub obj Saved { amount: i32 }",
      "pub fn read() -> Saved = Saved { amount: find(User { score: 3 }) }",
    ].join("\n");
    const check = (source: string) => {
      const options = {
        entryPath,
        files: {
          [entryPath]: [
            "use src::profiles::read as fetch",
            "use src::prices::{ Item, price }",
            "pub fn main() -> i32 = price(Item { amount: fetch().amount })",
          ].join("\n"),
          [prices]: [
            "pub obj Item { amount: i32 }",
            "pub fn price(item: Item) -> i32 = item.amount",
          ].join("\n"),
          [profiles]: source,
        },
      };
      const result = session.analyze(options);
      expect(result.diagnostics).toEqual([]);
      expect(result).toEqual(analyze(options));
      return result;
    };
    const before = check(original);
    const renamed = check(original.replaceAll("user", "user_id"));
    expect(session.stats()?.reusedSignatures).toBe(0);
    expect(renamed.modules[prices]).toBe(before.modules[prices]);
    const use = renamed.references.find((r) => r.span.file === prices)!;
    expect(before.references).toContain(use);
    expect(Object.isFrozen(use.definition)).toBe(true);
    const edited = renamed.definitions.find((d) => d.name === "user_id")!;
    expect(Object.isFrozen(edited.span)).toBe(true);
    // The alias, call and field in the unchanged importer all move back.
    check(original);
  });

  it("checks header changes before reading a previous layer of imports", () => {
    const session = createAnalysisSession();
    const prices = "/src/prices.voyd";
    const sizes = "/src/sizes.voyd";
    const items = "/src/items.voyd";
    const price = "use src::items::Item\npub fn price(n: Item) -> i32 = n.cost";
    const size = "use src::items::Item\npub fn size(n: Item) -> i32 = n.size";
    const files: Record<string, string> = {
      [entryPath]: "use src::prices::price\nuse src::sizes::size",
      [items]: "pub obj Item { cost: i32, size: i32 }",
      [prices]: price,
      [sizes]: size,
    };
    const reads: string[] = [];
    const check = () => {
      reads.length = 0;
      const options = {
        entryPath,
        sourceRoot: "/src",
        readFile(file: string) {
          reads.push(file);
          return files[file];
        },
      };
      const result = session.analyze(options);
      expect(result).toEqual(
        analyze({ ...options, readFile: (file) => files[file] }),
      );
      return result;
    };
    const first = check();
    expect(first.diagnostics).toEqual([]);
    files[prices] = price.replaceAll(/\bn\b/g, "item");
    expect(check().modules[sizes]).toBe(first.modules[sizes]);
    expect(reads.filter((path) => path === prices)).toHaveLength(1);
    expect(session.stats()).toMatchObject({
      parsed: 1,
      reusedSignatures: 2,
      checkedBodies: 1,
      reusedBodies: 1,
    });
    files[items] = files[items]!.replace("size: i32", "size: String");
    expect(check().diagnostics[0]?.span.file).toBe(sizes);
    files["/src/catalog.voyd"] = "pub obj Item { size: i32, cost: i32 }";
    files[prices] = price.replace("items", "catalog");
    files[sizes] = size.replace("items", "catalog");
    expect(check().diagnostics).toEqual([]);
    expect(reads).not.toContain(items);
  });

  it("refreshes receiver observations when just the cursor moves", () => {
    const session = createAnalysisSession();
    const source = [
      "obj Item { price: i32 }",
      "obj Cart { total: i32 }",
      "fn add(item: Item, cart: Cart) -> i32 = item.price + cart.total",
    ].join("\n");
    for (const field of ["price", "total", undefined, "price"]) {
      const options = {
        entryPath,
        source,
        memberAt: field
          ? { file: entryPath, start: source.indexOf("." + field) + 1 }
          : undefined,
      };
      const result = session.analyze(options);
      expect(result).toEqual(analyze(options));
      expect(result.members?.map((m) => m.name)).toEqual(
        field ? [field] : undefined,
      );
    }
  });

  it("agrees with async SDK parsing and checking across edits inside UTF-16 spans", async () => {
    const sdk = createSdk();
    const session = createAnalysisSession();
    const source =
      "/// 🪐\r\nfn size(value: i32) -> i32 = value\r\npub fn main() -> i32 = size(1)";
    const syntax = parse({ file: entryPath, source });
    expect(syntax).toEqual(await sdk.parse({ file: entryPath, source }));
    expect(syntax.declarations[0]).toMatchObject({
      name: "size",
      doc: "🪐",
      name_span: { file: entryPath, start: 11, end: 15 },
    });
    expect(() => parse({ file: entryPath, source: "fn ???" })).toThrow(
      ParseError,
    );
    for (const current of [
      source,
      source.replace("value:", "value :"),
      source.replace("1)", "true)"),
      source,
    ]) {
      const options = { entryPath, source: current };
      const result = session.analyze(options);
      expect(result).toEqual(analyze(options));
      expect(result.diagnostics).toEqual(
        (await sdk.check(options)).diagnostics,
      );
      const use = result.references.find(
        (r) => r.span.start === current.indexOf("value\r"),
      );
      expect(use?.definition.start).toBe(current.indexOf("value"));
    }
  });
});

it("reports a constant structural hash once at the key use without blocking compilation", async () => {
  const source = `obj Key { id: i32, label: String }
impl Eq<Key> for Key
  fn eq(self, { other: Key }) -> bool = self.id == other.id
obj Wrap { keys: Array<Optional<Key>> }
pub fn main() -> i32
  let first = Key { id: 4, label: "first" }
  let next = Key { id: 4, label: "next" }
  assert(first == next)
  var entries = Dict<Wrap, i32>()
  entries[Wrap { keys: [Some { value: first }] }] = 42
  entries[Wrap { keys: [Some { value: next }] }] ?? -1`;
  const sdk = createSdk();
  const result = success(await sdk.compile({ source }));
  expect(result.diagnostics).toMatchObject([
    {
      severity: "warning",
      code: "constant-hash",
      message: expect.stringContaining("self.id.hash(into: into)"),
      span: { start: source.indexOf("Dict<Wrap") },
    },
  ]);
  await expect(result.run({ entryName: "main" })).resolves.toBe(42);
  // A NUL in a quoted export name fails at emission, after checking.
  // Preserve the warning once, behind the error, even across a check.
  const invalid = { source: source.replace("main()", "'bad\0name'()") };
  const check = await sdk.check(invalid);
  expect(check.diagnostics).toMatchObject([{ code: "constant-hash" }]);
  expect(await createSdk({ compilerCache: "none" }).check(invalid)).toEqual(
    check,
  );
  const failed = await sdk.compile(invalid);
  expect(failed.success).toBe(false);
  expect(failed.diagnostics).toEqual([
    expect.objectContaining({ severity: "error", code: "emit.export" }),
    ...check.diagnostics,
  ]);
  const withHash =
    source +
    `
impl Hash<Key> for Key
  fn hash(self, { into: std::traits::Hasher }) -> void
    self.id.hash(into: into)`;
  expect(success(await sdk.compile({ source: withHash })).diagnostics).toEqual(
    [],
  );
});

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
pub fn '$byteCopy'() -> i32 = 42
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
      "$byteCopy",
      "$metric.liveFrames",
    ]) {
      await expect(result.run({ entryName })).resolves.toBe(42);
    }
    // Returning a large slice uses the bulk accessor if this module
    // provides one. A legacy namesake must remain a public entry.
    const file = "a".repeat(65_533) + "é🍏.voyd";
    await expect(
      result.run({ entryName: "base_name", args: ["a/" + file] }),
    ).resolves.toBe(file);
  },
);

it("keeps cost reporting separate from diagnostics, program bytes and execution", async () => {
  const sdk = await loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
  const source = await readFile(
    new URL("../../../../apps/benchmarks/voyd/costs.voyd", import.meta.url),
    "utf8",
  );
  for (const optimizationLevel of ["none", "voyd", "release"] as const) {
    const options = { source, optimizationLevel };
    const plain = await sdk.compile(options);
    const reported = await sdk.compile({ ...options, explainCosts: true });
    if (!plain.success || !reported.success)
      throw new Error(
        JSON.stringify([plain.diagnostics, reported.diagnostics]),
      );
    expect(plain).not.toHaveProperty("costs");
    expect(reported.diagnostics).toEqual(plain.diagnostics);
    expect(Buffer.from(reported.wasm).equals(plain.wasm)).toBe(true);
    for (const program of [plain, reported]) {
      await expect(
        program.run({ entryName: "snapshot", args: [true] }),
      ).resolves.toBe(12);
      await expect(
        program.run({ entryName: "captured", args: [41] }),
      ).resolves.toBe(42);
    }
    const costs = reported.costs!;
    const copies = costs.filter((row) => row.kind === "copy");
    expect(copies).toHaveLength(1);
    const [copy] = copies;
    expect(copy.certainty).toBe("possible");
    expect(source.slice(copy.span.start, copy.span.end)).toBe("table");
    const [write] = copy.related;
    expect(source.slice(write.start, write.end)).toBe('table["b"]');
    expect(costs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "snapshot",
          certainty: "emitted",
          span: copy.span,
        }),
        expect.objectContaining({
          kind: "escape",
          owner: expect.stringMatching(/::increment$/),
        }),
        expect.objectContaining({
          kind: "suspension",
          owner: expect.stringMatching(/::waiting$/),
          related: [expect.any(Object)],
        }),
        expect.objectContaining({
          kind: "boxing",
          ty: expect.stringContaining("Item"),
          certainty: "emitted",
        }),
        expect.objectContaining({
          kind: "boxing",
          ty: "Array<i32>",
          certainty: optimizationLevel === "none" ? "emitted" : "avoided",
        }),
        expect.objectContaining({
          kind: "snapshot",
          owner: expect.stringMatching(/::size$/),
          certainty: optimizationLevel === "none" ? "emitted" : "avoided",
        }),
      ]),
    );
    // The lexical cleanup was inlined. Only the returned closure survives.
    expect(
      costs.filter((row) => row.kind === "closure").map((row) => row.owner),
    ).toEqual([expect.stringMatching(/::increment$/)]);
  }
  const invalid = await sdk.compile({
    source: "pub fn f() -> i32 = missing",
    explainCosts: true,
  });
  expect(invalid.success).toBe(false);
  expect(invalid).not.toHaveProperty("costs");
  expect(await sdk.compile({ source })).not.toHaveProperty("costs");
});

it("locates a possible copy through forwarded loans without blaming a sibling write", async () => {
  const sdk = await loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
  const source = `obj Pair { left: Dict<i32, i32>, right: Dict<i32, i32> }
fn insert(~xs: Dict<i32, i32>) -> void
  xs[2] = 42
fn update(~pair: Pair) -> void
  insert(~pair.left)
fn other(~pair: Pair) -> void
  insert(~pair.right)
pub fn main() -> i32
  var state = Pair { left: Dict<i32, i32>(), right: Dict<i32, i32>() }
  let saved = state.left
  other(~state)
  update(~state)
  saved.len() + state.left.len()`;
  const result = await sdk.compile({
    source,
    optimizationLevel: "voyd",
    explainCosts: true,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const copies = result.costs!.filter((row) => row.kind === "copy");
  expect(
    copies.map((row) =>
      row.related.map((span) => source.slice(span.start, span.end)),
    ),
  ).toEqual([["update(~state)"]]);
  await expect(result.run({ entryName: "main" })).resolves.toBe(1);
});

it("preserves cleanup errors and their spans across the worker protocol", async () => {
  const sdk = await loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
  const result = await sdk.compile({
    source: `pub fn main() -> i32
  try
    panic("body")
  finally:
    panic("release")`,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  await expect(
    result.run({ entryName: "main", isolation: "worker" }),
  ).rejects.toMatchObject({
    name: "VoydPanic",
    message: "body",
    suppressed: [
      {
        name: "VoydPanic",
        message: "release",
        span: { start: expect.any(Number) },
      },
    ],
  });
});

it("round-trips unsigned JS values through native lanes and boxed fields", async () => {
  const sdk = await loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
  const result = await sdk.compile({
    source: `pub obj Payload { tag: u32, items: Array<u64> }
pub fn narrow(n: u32) -> u32 = n
pub fn wide(n: u64) -> u64 = n
pub fn copy_payload(data: Payload) -> Payload = data`,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const tag = 0xffff_ffff;
  const items = [0n, 1n << 63n, (1n << 64n) - 1n];
  const invoke = (entryName: string, value: unknown) =>
    result.run({ entryName, args: [value] });
  await expect(invoke("narrow", tag)).resolves.toBe(tag);
  await expect(invoke("wide", items[2])).resolves.toBe(items[2]);
  await expect(invoke("wide", 42)).resolves.toBe(42n);
  await expect(invoke("copy_payload", { tag, items })).resolves.toEqual({
    tag,
    items,
  });
  for (const n of [-1, tag + 1, 0.5])
    await expect(invoke("narrow", n)).rejects.toThrow(/u32/);
  for (const n of [-1n, 1n << 64n, Number.MAX_SAFE_INTEGER + 1])
    await expect(invoke("wide", n)).rejects.toThrow(/u64/);
});

it.each(["none", "voyd", "release"] as const)(
  "maps a panic and its callers to the compiled source graph (%s)",
  async (optimizationLevel) => {
    const stage = process.env.VOYD_SELFHOST_COMPILER;
    const sdk = stage ? await loadSelfHostedCompiler(stage) : createSdk();
    const files = {
      "main.voyd":
        "use src::inner::load\npub fn main() -> i32\n  let amount = load(43)\n  amount + 1",
      "inner.voyd":
        "fn invert(v: i32) -> i32\r\n  128 / v\r\npub fn load(n: i32) -> i32\r\n  invert(n - 43) + 1",
    };
    const result = await sdk.compile({ optimizationLevel, files });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    const failure = await captureWasmFailure(() =>
      result.run({ entryName: "main" }),
    );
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
    if (optimizationLevel !== "release") return;

    const shifted = {
      "main.voyd": files["main.voyd"].replace("= load", "=    load"),
      "inner.voyd": "// moved 🪴\r\n" + files["inner.voyd"],
    };
    const input = await sdk.compile({ files, optimizationLevel: "voyd" });
    const next = await sdk.compile({
      files: shifted,
      optimizationLevel: "voyd",
    });
    const warm = await sdk.compile({ files: shifted, optimizationLevel });
    if (!input.success || !next.success || !warm.success)
      throw new Error("Failed to move the panic fixture");
    const moved = relocateRelease(next.wasm, {
      input: input.wasm,
      bytes: result.wasm,
    });
    expect(moved).toBeDefined();
    // Requesting WAT always runs the optimizer from scratch.
    const fresh = await sdk.compile({
      files: shifted,
      optimizationLevel,
      emitWasmText: true,
    });
    if (!fresh.success) throw new Error(JSON.stringify(fresh.diagnostics));
    expect(Buffer.from(fresh.wasm).equals(moved!)).toBe(true);
    expect(Buffer.from(fresh.wasm).equals(warm.wasm)).toBe(true);
    const shiftedError = await captureWasmFailure(() =>
      warm.run({ entryName: "main" }),
    );
    const frames = formatVoydStack(shiftedError, warm.module);
    expect(frames).toMatch(/inner\.voyd:3:3\)/);
    expect(frames).toMatch(/inner\.voyd:5:3\)/);
    expect(frames).toMatch(/main\.voyd:3:19\)/);
    expect(formatVoydStack(failure, result.wasm)).toBe(stack);
  },
);

it("replaces passive literal data without reusing code after a branch changes", async () => {
  const sdk = await loadSelfHostedCompiler(process.env.VOYD_SELFHOST_COMPILER);
  const build = async (literal: string, threshold: number) => {
    const source = `pub fn pick(n: i32) -> String = if n > ${threshold}: "${literal}" else: "blue"`;
    const input = success(
      await sdk.compile({ source, optimizationLevel: "voyd" }),
    );
    const result = success(
      await sdk.compile({ source, optimizationLevel: "release" }),
    );
    return { input: input.wasm, bytes: result.wasm, result, source };
  };
  const first = await build("red", 1);
  const longer = "橙".repeat(100);
  const next = await build(longer, 1);
  const moved = relocateRelease(next.input, first);
  expect(moved).toBeDefined();
  const fresh = success(
    await sdk.compile({
      source: next.source,
      optimizationLevel: "release",
      emitWasmText: true,
    }),
  );
  expect(Buffer.from(fresh.wasm).equals(moved!)).toBe(true);
  expect(Buffer.from(fresh.wasm).equals(next.bytes)).toBe(true);
  const changed = await build("green", 2);
  expect(relocateRelease(changed.input, next)).toBeUndefined();
  const pick = (item: typeof first) =>
    item.result.run({ entryName: "pick", args: [2] });
  await expect(pick(first)).resolves.toBe("red");
  await expect(pick(next)).resolves.toBe(longer);
  await expect(pick(changed)).resolves.toBe("blue");
});

it("retains failing assertion spans and reports filtered tests in order", async () => {
  const source = `use src::helper::is_valid

test "selected failure"
  assert(false)

test "excluded"
  assert(false)

test "selected success"
  assert(is_valid())`;
  const files = {
    helper: `pub fn is_valid() -> bool = true
test "selected child"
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

it("relinks attribute definitions, filters, requirements and bound edits in cached projects", async () => {
  const sdk = await loadSelfHostedCompiler();
  const clean = await loadSelfHostedCompiler(undefined, {
    compilerCache: "none",
  });
  const session = createAnalysisSession();
  const schema = "pub attribute mark(n: i32 = 1) on field";
  const facade = "pub use src::schema::mark as keep";
  const library = `use src::api::keep
use std::debug::Debug
pub derive Names for obj T
  requires Debug
  impl T
    each f in T.fields where f.has(keep):
      fn $f() -> i32 = $f.attr(keep).n`;
  const source = `use src::library::Names
use src::api::keep as tag
@derive(Names)
obj Item<A, B> { @tag() x: A, y: B }`;
  for (const [lib, application, attribute, api, expected] of [
    [library, source, schema, facade, "impl<A: Debug, B>"],
    [library, source, schema.replace("1)", "2)"), facade, "2"],
    [library, source.replace("@tag()", "@tag(-7)"), schema, facade, "-7"],
    [library, source, schema.replace("field", "variant"), facade, null],
    [library, source, schema.replace("i32", "bool"), facade, null],
    [library, source, schema, facade.replace("keep", "other"), null],
    [library.replace("attr(keep)", "attr(gone)"), source, schema, facade, null],
    [
      library.replace("  impl", "  requires f in T.fields: @keep\n  impl"),
      source,
      schema,
      facade,
      null,
    ],
    [
      library.replace("where f", "where not f").replace(".n", "?.n ?? 0"),
      source,
      schema,
      facade,
      "impl<A, B: Debug>",
    ],
    [library, source.replace("@tag()", "      "), schema, facade, "impl<A, B>"],
    [library, source, schema, facade, "fn x()"],
  ] as const) {
    const options = {
      entryPath: "/src/main.voyd",
      files: {
        "/src/main.voyd": application,
        "/src/library.voyd": lib,
        "/src/schema.voyd": attribute,
        "/src/api.voyd": api,
      },
    };
    const warm = await sdk.analyze(options);
    const cold = await clean.analyze(options);
    expect(warm.expansions).toEqual(cold.expansions);
    expect(warm.diagnostics).toEqual(cold.diagnostics);
    expect(warm.modules).toEqual(cold.modules);
    expect(session.analyze(options)).toEqual(analyze(options));
    if (expected === null) expect(warm.diagnostics.length).toBeGreaterThan(0);
    else {
      expect(warm.diagnostics).toEqual([]);
      expect(warm.expansions).toContain(expected);
    }
  }
});

it("bounds adversarial metadata in a session and never returns a staged prefix", async () => {
  const sdk = await loadSelfHostedCompiler();
  const first = `derive First for obj T
  impl T
    fn generated() -> i32 = 1
@derive(First)
obj FirstItem {}`;
  const repeat = (n: number) => Array.from({ length: n }, (_, i) => "x" + i);
  const large = "x".repeat(16_384);
  const shared = `attribute value(data: String = "${large}") on field
obj Many { ${repeat(512)
    .map((n) => "@value() " + n + ": i32")
    .join(", ")} }`;
  expect((await sdk.check({ source: shared })).diagnostics).toEqual([]);
  const budget = `${first}
attribute note(data: String) on obj
derive Repeat for obj T
  impl T
    fn all() -> void
      each f in T.fields:
        let data = $T.attr(note).data
@derive(Repeat)
@note("${large}")
obj Second { ${repeat(8)
    .map((n) => n + ": i32")
    .join(", ")} }`;
  for (const [source, reason] of [
    [budget, "budget"],
    [
      "attribute a(x: i32) on obj\n@a(" +
        repeat(65)
          .map(() => "1")
          .join(",") +
        ")\nobj X {}",
      "64 arguments",
    ],
    [
      "attribute a(x: Array<i32>) on obj\n@a([" +
        "0,".repeat(4097) +
        "])\nobj X {}",
      "4096",
    ],
    ["attribute a(x: Array<i32>) on obj\n@a(" + "[".repeat(5000), "literal"],
    [
      "attribute a(x: String) on obj\nderive D for obj T\n  impl T\n    fn m() -> i32 = $T.attr(a).x" +
        ".x".repeat(30_000),
      "nesting exceeds",
    ],
  ]) {
    const rejected = await sdk.analyze({ source });
    expect(rejected.diagnostics[0]?.message).toContain(reason);
    expect(rejected.expansions).toBe("");
    expect(
      Object.values(rejected.modules)
        .flatMap((m) => m.declarations)
        .some((d) => d.name === "generated"),
    ).toBe(false);
  }
  expect((await sdk.analyze({ source: first })).expansions).toContain(
    "fn generated()",
  );
});

it("drops generated declarations when the last derivation is removed", async () => {
  const sdk = createSdk();
  const source = `derive Answer for obj T
  impl T
    fn answer(self) -> i32 = 42
@derive(Answer)
obj Note {}
pub fn main() -> i32 = 0`;
  const first = success(await sdk.compile({ source }));
  const file = Object.keys(first.analysis.modules).find((f) =>
    f.endsWith("/main.voyd"),
  )!;
  expect(
    first.analysis.modules[file]!.declarations.map((d) => d.name),
  ).toContain("answer");
  const edited = source.replace("@derive(Answer)", "               ");
  const result = success(await sdk.compile({ source: edited }));
  const fresh = success(await createSdk().compile({ source: edited }));
  expect(result.analysis.modules[file]).toEqual(fresh.analysis.modules[file]);
});

describe("source policy", () => {
  const sourcePolicy: SourcePolicy = ({ file }) =>
    file.includes("/archive/") ? "Archive reads disabled" : undefined;
  const source = "use src::catalog::price\npub fn main() -> i32 = price()";
  const files = {
    catalog: "// 🪐\npub use src::archive::prices::price",
    "archive\\prices": "pub fn price() -> i32 = 42",
  };

  it("checks only probed files, including warm virtual imports and the entry itself", async () => {
    for (const sdk of [createSdk(), createBrowserSdk()]) {
      expect((await sdk.compile({ source, files })).success).toBe(true);
      const denied = await sdk.compile({ source, files, sourcePolicy });
      expect(denied.success).toBe(false);
      expect(denied.diagnostics).toMatchObject([
        {
          phase: "resolve",
          message: expect.stringContaining(
            "archive/prices.voyd: Archive reads disabled",
          ),
          span: {
            file: expect.stringMatching(/catalog\.voyd$/),
            start: files.catalog.indexOf("pub use"),
            end: files.catalog.length,
          },
        },
      ]);
      expect(Object.values(denied.analysis.sources)).not.toContain(
        files["archive\\prices"],
      );
      expect(
        (await sdk.check({ source: "pub fn main() = 1", files, sourcePolicy }))
          .diagnostics,
      ).toEqual([]);
      const entry = await sdk.check({
        entryPath: "archive/prices",
        files,
        sourcePolicy,
      });
      expect(entry.diagnostics[0].message).toContain("Archive reads disabled");
      expect(entry.sources).toEqual({});
      expect((await sdk.compile({ source, files })).success).toBe(true);
    }
    expect(
      analyze({ source, files, sourcePolicy }).diagnostics[0].message,
    ).toContain("Archive reads disabled");
  });

  it("checks normalized package candidates without falling back to a second root", async () => {
    const sdk = createBrowserSdk();
    const options = {
      source: "use pkg::prices::price\npub fn main() -> i32 = price()",
      files: {
        "archive/@voyd-lang/prices/src/pkg": "pub use self::values::price",
        "archive/@voyd-lang/prices/src/values": "pub fn price() -> i32 = 1",
        "public/prices/pkg": "pub fn price() -> i32 = 2",
      },
      pkgDirs: ["vendor\\..\\archive", "public"],
    };
    expect(
      await success(await sdk.compile(options)).run({ entryName: "main" }),
    ).toBe(1);
    const denied = await sdk.check({ ...options, sourcePolicy });
    expect(denied.diagnostics[0].message).toContain(
      "/archive/@voyd-lang/prices/src/pkg.voyd",
    );
    const explicit = await sdk.check({
      ...options,
      packages: { prices: "public/../archive/@voyd-lang/prices/src" },
      sourcePolicy: ({ packageName, module }) =>
        packageName === "prices" && module === "pkg::prices::values"
          ? "Private table"
          : undefined,
    });
    expect(explicit.diagnostics[0].message).toContain(
      "src::main -> pkg::prices -> pkg::prices::values",
    );
  });

  it("checks real paths behind discovered package aliases", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "voyd-policy-"));
    try {
      const archive = path.join(dir, "archive");
      const modules = path.join(dir, "node_modules");
      await mkdir(archive);
      await mkdir(modules);
      await writeFile(
        path.join(archive, "pkg.voyd"),
        "pub fn price() -> i32 = 1",
      );
      await symlink(archive, path.join(modules, "prices"), "junction");
      const options = {
        roots: { src: dir },
        source: "pub fn main() -> i32 = pkg::prices::price()",
      };
      const sdk = createSdk();
      expect((await sdk.check(options)).diagnostics).toEqual([]);
      const result = await sdk.check({ ...options, sourcePolicy });
      expect(result.diagnostics[0].message).toContain("archive/pkg.voyd");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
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
  // A consumer inspecting the public index cannot corrupt the cached program.
  const entry = Object.keys(first.analysis.modules).find((file) =>
    file.endsWith("/main.voyd"),
  )!;
  expect(() =>
    Array.prototype.pop.call(first.analysis.modules[entry]!.declarations),
  ).toThrow();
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
    const catalog = `pub obj Entry { price: i32 }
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
    const privateField = await check(
      catalog.replace("price: i32", "priv price: i32"),
    );
    expect(privateField.diagnostics).toMatchObject([
      {
        code: "access",
        span: { file: entryPath.replaceAll("\\", "/") },
      },
    ]);
    await expect(check(catalog)).resolves.toMatchObject({ value: 12 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// One module covers authority selection, deadlines, and generated contracts.
// The unused remove method is deliberate. It has no perform site in the app.
describe("the SDK capability boundary", () => {
  const sdk = createSdk();
  let program: CompileSuccessResult;
  beforeAll(async () => {
    program = success(
      await sdk.compile({
        includeTests: true,
        instrument: true,
        source: `use std::time
use std::task
use std::input
use std::io

@voyd::capability(id: "demo.database")
pub trait Database
  @voyd::operation(id: ".by_key")
  fn lookup(self, key: String) -> String
  @operation(id: ".by_id")
  fn lookup(self, id: i64) -> String
  fn remove(self, id: i64) -> void

@capability(id: "demo.write")
pub trait Write

pub fn by_key(): Database -> String
  Database::lookup("name")

pub fn by_id(): Database -> String
  Database::lookup(12i64)

pub fn handled() -> String
  try
    by_key()
  Database::lookup(tail, key: String):
    tail(key)
  Database::lookup(tail, id: i64):
    tail("other")
  Database::remove(tail, id):
    tail()

pub fn current(): time::Clock -> i64
  time::Clock::system_now()

pub fn binary(): io::Stdio -> Result<i64, io::IoError>
  io::copy(io::stdin, to: stdout, chunk_size: 3)

pub fn line(): input::Input -> String
  input::read_line() ?? "eof"

pub fn emit(): output::Output -> void
  output::Output::write("é")
  output::Output::write("X")

pub fn children(): task::TaskRuntime -> i32
  let a = task::spawn(() => 1)
  a.await()
  task::detach(() => 2)
  3

pub fn spin() -> void
  while true:
    void

pub fn yield_once(): task::TaskRuntime -> void
  task::yield_now()

test "lookup"
  assert(by_key() == "ok")`,
      }),
    );
  });

  it("denies ambient effects in both SDKs and inspects only escaping requests", async () => {
    const request = { entryName: "by_key" };
    const expected = program.inspect(request);
    expect(expected).toMatchObject({
      scope: "entry",
      capabilities: ["demo.database"],
      missing: [
        { kind: "operation", id: "demo.database.by_key", reason: "missing" },
      ],
    });
    expect(program.inspect({ entryName: "handled" }).requests).toEqual([]);
    await expect(program.run({ entryName: "handled" })).resolves.toBe("name");
    expect(program.inspect({ entryName: "children" }).missing).toEqual([]);
    expect(() => program.inspect({ entryName: "absent" })).toThrow(/No public/);
    for (const host of [sdk, createBrowserSdk()]) {
      const module = await WebAssembly.compile(Uint8Array.from(program.wasm));
      expect(await host.inspect(program.wasm, request)).toEqual(expected);
      expect(await host.inspect(module, request)).toEqual(expected);
      for (const entryName of ["emit", "line", "current", "by_key"]) {
        await expect(
          host.run({ wasm: module, entryName }),
        ).rejects.toBeInstanceOf(UnhandledCapabilityError);
      }
    }
  });

  it("grants one overload or an exact typed implementation of the complete capability", async () => {
    const source = generateBindings(program);
    expect(source).toContain(
      '["lookupByKey"]: defineOperation<[key: string], string>',
    );
    expect(source).toContain(
      '["lookupById"]: defineOperation<[id: bigint], string>',
    );
    expect(source).toContain('["remove"]: defineOperation<[id: bigint], void>');
    expect(source).toContain("export type DatabaseHandlers");
    expect(source).toContain('defineCapability("demo.write", {');
    const [key, id, remove] = program.capabilities[0]!.operations;
    const Database = defineCapability("demo.database", {
      lookupByKey: defineOperation<[string], string>(key!.contract),
      lookupById: defineOperation<[bigint], string>(id!.contract),
      remove: defineOperation<[bigint], void>(remove!.contract),
    });
    const one = grant.operation(Database.lookupByKey, (key) =>
      key.toUpperCase(),
    );
    const sandbox = sdk.sandbox({ grants: [one] });
    expect(
      (await sandbox.inspect(program, { entryName: "by_key" })).missing,
    ).toEqual([]);
    await expect(sandbox.run(program, { entryName: "by_key" })).resolves.toBe(
      "NAME",
    );
    await expect(
      sandbox.run(program, { entryName: "by_id" }),
    ).rejects.toMatchObject({ operation: { id: "demo.database.by_id" } });
    const both = grant.capability(Database, {
      lookupByKey: async (key) => (key === "name" ? "ok" : "unknown"),
      lookupById: (id) => id.toString(),
      remove: () => {},
    });
    await expect(
      program.run({ entryName: "by_id", grants: [both] }),
    ).resolves.toBe("12");
    await expect(program.runTests({ grants: [both] })).resolves.toMatchObject({
      passed: 1,
    });
    const missing = await sdk.sandbox().runTests(program);
    expect(missing.results[0]?.error).toBeInstanceOf(UnhandledCapabilityError);
    expect(() => sdk.sandbox({ grants: [both, one] })).toThrow(
      /Duplicate operation/,
    );
    expect(() =>
      grant.capability(
        Database,
        // @ts-expect-error Whole-capability grants cannot omit overloads.
        { lookupByKey: () => "ok" },
      ),
    ).toThrow(/Missing implementation/);
    expect(() =>
      grant.capability(Database, {
        lookupByKey: () => "ok",
        lookupById: () => "ok",
        remove: () => {},
        // @ts-expect-error Unknown operations do not extend the public contract.
        other: () => {},
      }),
    ).toThrow(/Unknown operation/);
  });

  it("shares no authority across runs and rejects forged invocation options and stale signatures", async () => {
    const raw = {
      ...Output.write.contract,
      id: "demo.database.by_key",
      effect: "demo.database",
    };
    const write = defineOperation<[string], void>(raw);
    let called = false;
    const sandbox = sdk.sandbox({
      grants: [
        write(() => {
          called = true;
        }),
      ],
    });
    const request = { entryName: "by_key" };
    expect((await sandbox.inspect(program, request)).missing).toEqual([
      { kind: "operation", id: raw.id, reason: "contract" },
    ]);
    await expect(sandbox.run(program, request)).rejects.toThrow(
      /contract mismatch/,
    );
    expect(called).toBe(false);
    const override = {
      ...request,
      grants: [grant.handler(raw.id, (control) => control.tail("bypassed"))],
    };
    await expect(sandbox.run(program, override)).rejects.toThrow(
      /fixed sandbox/,
    );
    await expect(
      sandbox.measure(program, { ...request, ...{ limits: { maxTasks: 2 } } }),
    ).rejects.toThrow(/fixed sandbox/);
    for (const option of [
      { policy: {} },
      { primitives: {} },
      { unexpected: {} },
    ]) {
      await expect(program.run({ ...request, ...option })).rejects.toThrow(
        /Unsupported SDK option/,
      );
    }
    await expect(program.run(request)).rejects.toBeInstanceOf(
      UnhandledCapabilityError,
    );
  });

  it("snapshots reusable authority and charges cumulative task and UTF-8 limits to each run", async () => {
    const lines: string[] = [];
    const grants: Grant[] = [grant.output((text) => lines.push(text))];
    const limits = { maxTasks: 1, maxOutputBytes: 2 };
    const sandbox = sdk.sandbox({ grants, limits });
    grants.splice(
      0,
      1,
      grant.input(() => "unexpected"),
    );
    limits.maxOutputBytes = 100;
    await expect(
      sandbox.run(program, { entryName: "line" }),
    ).rejects.toBeInstanceOf(UnhandledCapabilityError);
    for (const executable of [program, program.wasm]) {
      await expect(
        sandbox.run(executable, { entryName: "emit" }),
      ).rejects.toMatchObject({ limit: "maxOutputBytes", maximum: 2 });
      await expect(
        sandbox.run(executable, { entryName: "children" }),
      ).rejects.toMatchObject({ limit: "maxTasks", maximum: 1 });
    }
    expect(lines).toEqual(["é", "é"]);
    const fresh = sdk.sandbox({
      grants: [
        grant.capability(Output, {
          write(text) {
            lines.push(text);
          },
        }),
      ],
      limits: { maxTasks: 2, maxOutputBytes: 3 },
    });
    await expect(
      fresh.measure(program, { entryName: "children" }),
    ).resolves.toMatchObject({ value: 3 });
    await fresh.run(program, { entryName: "emit" });
    expect(lines).toEqual(["é", "é", "é", "X"]);
    for (const limits of [
      { timeoutMs: 0 },
      { timeoutMs: 2 ** 31 },
      { maxTasks: -1 },
      { maxOutputBytes: 1.5 },
    ])
      expect(() => sdk.sandbox({ limits })).toThrow(/Invalid execution limit/);
  });

  it("rejects run-only deadlines in both HTTP scopes before starting the program", async () => {
    const wasm = program.module;
    await expect(
      sdk.serveWebModule({
        wasm,
        // @ts-expect-error A listener has no per-invocation timeout.
        run: { limits: { timeoutMs: 100 } },
      }),
    ).rejects.toThrow(/timeoutMs.*HTTP/);
    await expect(
      sdk.serveWebModule({
        wasm,
        run: { limits: { maxTasks: 0, maxOutputBytes: 0 } },
        // @ts-expect-error Request budgets also exclude the worker deadline.
        request: { limits: { timeoutMs: 100 } },
      }),
    ).rejects.toThrow(/timeoutMs.*HTTP/);
  });

  it("separates byte grants, observes backpressure and counts output before delivery", async () => {
    const entryName = "binary";
    await expect(
      program.run({
        entryName,
        grants: [grant.input(() => "text"), grant.output(() => {})],
      }),
    ).rejects.toMatchObject({ operation: { id: "voyd.std.input.read_bytes" } });

    const output: number[] = [];
    const sink = grant.outputBytes(async (bytes) => {
      await Promise.resolve();
      output.push(...bytes);
    });
    const source = () => {
      const chunks = [Uint8Array.of(0, 255), Uint8Array.of(128), null];
      return grant.inputBytes((max, signal) => {
        expect(max).toBe(3);
        expect(signal.aborted).toBe(false);
        if (chunks.length === 2) expect(output).toEqual([0, 255]);
        return chunks.shift();
      });
    };
    await expect(
      program.run({ entryName, grants: [source(), sink] }),
    ).resolves.toEqual({ $variant: "Ok", value: 3n });
    expect(output).toEqual([0, 255, 128]);
    output.length = 0;
    const limited = sdk.sandbox({
      grants: [source(), sink],
      limits: { maxOutputBytes: 2 },
    });
    await expect(limited.run(program, { entryName })).rejects.toMatchObject({
      limit: "maxOutputBytes",
    });
    expect(output).toEqual([0, 255]);

    for (const data of [new Uint8Array(), new Uint8Array(4)])
      await expect(
        program.run({
          entryName,
          grants: [grant.inputBytes(() => data), sink],
        }),
      ).resolves.toMatchObject({ $variant: "Err", error: { code: "EIO" } });
    await expect(
      program.run({
        entryName,
        grants: [
          grant.inputBytes(() => Uint8Array.of(0)),
          grant.outputBytes(() => {
            throw new Error("closed");
          }),
        ],
      }),
    ).resolves.toMatchObject({ $variant: "Err", error: { code: "EIO" } });
  });

  it("provides input and time explicitly, including partial clocks", async () => {
    const clock = createDeterministicRuntime({ startSystemMs: 123 });
    const sandbox = sdk.sandbox({
      grants: [grant.input(async () => "value"), ...grant.time(clock)],
    });
    await expect(sandbox.run(program, { entryName: "line" })).resolves.toBe(
      "value",
    );
    await expect(sandbox.run(program, { entryName: "current" })).resolves.toBe(
      123n,
    );
    await expect(
      program.run({ entryName: "line", grants: [grant.input(() => null)] }),
    ).resolves.toBe("eof");
    await expect(
      program.run({
        entryName: "current",
        grants: grant.time({ sleepMillis: async () => {} }),
      }),
    ).rejects.toBeInstanceOf(UnhandledCapabilityError);
  });

  it("isolates Wasm without moving handlers, enforces hard deadlines and preserves failures", async () => {
    const sandbox = sdk.sandbox({
      isolation: "worker",
      grants: [
        grant.handler("demo.database.by_key", async (control, key) =>
          control.tail(key.toUpperCase()),
        ),
      ],
    });
    await expect(sandbox.run(program, { entryName: "by_key" })).resolves.toBe(
      "NAME",
    );
    await expect(
      sandbox.run(program, { entryName: "emit" }),
    ).rejects.toBeInstanceOf(UnhandledCapabilityError);
    await expect(
      sandbox.measure(program, { entryName: "children" }),
    ).resolves.toMatchObject({ value: 3 });
    await expect(
      sdk.run({
        wasm: program.wasm,
        entryName: "spin",
        limits: { timeoutMs: 150 },
      }),
    ).rejects.toBeInstanceOf(ExecutionLimitError);
    await expect(
      program.run({
        entryName: "children",
        isolation: "worker",
        limits: { maxTasks: 0 },
      }),
    ).rejects.toMatchObject({ limit: "maxTasks" });
    const entered = Promise.withResolvers<AbortSignal>();
    const run = program.runManaged({
      entryName: "by_id",
      isolation: "worker",
      grants: [
        grant.handler("demo.database.by_id", (control) => {
          entered.resolve(control.signal);
          return new Promise<never>(() => {});
        }),
      ],
    });
    const signal = await entered.promise;
    run.cancel("stop");
    await expect(run.outcome).rejects.toBeInstanceOf(CancelledRunError);
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBe("stop");
    expect(run.stats()).toEqual({
      activeTasks: 0,
      pendingContinuations: 0,
      spawnedTasks: 0,
    });
  });

  it("propagates clock scheduler failures through local and isolated measurement", async () => {
    const clock = grant.time({
      sleepMillis: async () => {},
      scheduleTask() {
        throw new Error("custom scheduler failed");
      },
    });
    for (const isolation of [undefined, "worker"] as const)
      await expect(
        program.measure({
          entryName: "yield_once",
          isolation,
          grants: clock,
        }),
      ).rejects.toThrow("custom scheduler failed");
  });
});
