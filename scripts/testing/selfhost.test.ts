import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  createCompilerSession,
  grant,
  Read,
  readArtifact,
  runWasm,
} from "@voyd-lang/js-host";
import { createAnalysis } from "@voyd-lang/sdk/analysis/browser";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import {
  concat,
  customSection,
  utf8,
  wasmSections,
} from "@voyd-lang/lib/wasm-sections.js";
import { captureWasmFailure } from "./wasm-stack.js";
import { formatVoydStack } from "@voyd-lang/sdk";
import {
  createSelfHostedCompiler,
  loadSelfHostedCompiler,
} from "@voyd-lang/sdk/selfhost";

const root = resolve(import.meta.dirname, "../..");
const bootstrap = "scripts/selfhost/bootstrap.mjs";
const sourceFlags = [
  "--conditions=voyd-source",
  "--import",
  "tsx",
  "--import",
  "./scripts/testing/selfhost-only.mjs",
];

// Build once for the entire file. Tests load their own compiler sessions
// from the independent rebuild and never write to that stage.
let dir: string;
let stage: ReturnType<typeof bootstrapCompiler>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "voyd-selfhost-"));
  stage = bootstrapCompiler(dir);
}, 120_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]) {
  execFileSync(process.execPath, [...sourceFlags, ...args], {
    cwd: root,
    stdio: "pipe",
  });
}

function bootstrapCompiler(dir: string) {
  run(bootstrap, "--out", dir);
  const file = join(dir, "stage3.wasm");
  const bytes = readFileSync(file);
  const module = new WebAssembly.Module(bytes);
  // Both runtime objects are required for a verified bootstrap set.
  const normal = readFileSync(join(dir, "runtime.wasm"));
  const measured = readFileSync(join(dir, "runtime-instrumented.wasm"));
  const other = join(dir, "rebuilt");
  run(bootstrap, "--from", file, "--out", other);
  const rebuilt = join(other, "stage3.wasm");
  return { file, bytes, module, normal, measured, other, rebuilt };
}

it("reaches an import-free fixed point from the pinned seed and a verified local build", () => {
  const { bytes, module, normal, measured, other, rebuilt } = stage;
  expect(bytes.includes(Buffer.from(root))).toBe(false);
  expect(bytes.equals(readFileSync(join(dir, "stage2.wasm")))).toBe(true);
  const folder = join(root, "packages/compiler/seed");
  const pin = JSON.parse(readFileSync(join(folder, "current.json"), "utf8"));
  const seed = JSON.parse(
    readFileSync(join(folder, pin.version, "build.json"), "utf8"),
  );
  const build = JSON.parse(readFileSync(join(dir, "build.json"), "utf8"));
  expect(build.seed).toBe(seed.compiler);
  expect(
    WebAssembly.Module.imports(
      new WebAssembly.Module(readFileSync(join(dir, "stage1.wasm"))),
    ),
  ).toEqual([]);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  expect(WebAssembly.Module.exports(module).map((e) => e.name)).toEqual(
    expect.arrayContaining([
      "compile",
      "runtime_object_version",
      "runtime_layout_capacity",
      "compile_project",
      "compile_explained",
      "compile_workspace",
      "compile_session",
      "compile_indexed",
      "compile_delta",
      "inspect_session",
      "semantic_cache_stats",
      "compile_changes",
      "compile_edits",
      "inspect_project",
      "document_project",
      "parse_file",
      "parse_cache_stats",
    ]),
  );

  expect(normal.equals(measured)).toBe(false);
  expect(bytes.equals(readFileSync(rebuilt))).toBe(true);
  expect(normal.equals(readFileSync(join(other, "runtime.wasm")))).toBe(true);
  expect(
    measured.equals(readFileSync(join(other, "runtime-instrumented.wasm"))),
  ).toBe(true);
});

it("rebuilds the import-free analyzer without a Wasm emitter or linker", () => {
  const bytes = readFileSync(join(dir, "analysis.wasm"));
  expect(bytes.equals(readFileSync(join(stage.other, "analysis.wasm")))).toBe(
    true,
  );
  const analyzer = new WebAssembly.Module(bytes);
  expect(WebAssembly.Module.imports(analyzer)).toEqual([]);
  const { functions, exports, requirements } = readArtifact(analyzer);
  expect(Object.keys(exports).sort()).toEqual([
    "analyze_project",
    "init_library",
    "parse_cache_stats",
    "parse_file",
    "semantic_cache_stats",
  ]);
  expect(requirements?.analyze_project?.operations).toEqual([
    "voyd.compiler.sources.read",
  ]);
  const sources = new Set(Object.values(functions).map((fn) => fn.span.file));
  expect(sources.has("/src/semantics.voyd")).toBe(true);
  for (const name of ["compiler", "wasm", "linker", "runtime_link", "relink"])
    expect(sources.has("/src/" + name + ".voyd")).toBe(false);
  const { analyze } = createAnalysis(analyzer);
  expect(analyze({ source: "pub fn main() -> i32 = 42" }).diagnostics).toEqual(
    [],
  );
  expect(() => createAnalysis(stage.module)).toThrow(/analyzer library/);
});

it("matches fresh builds after edits, failures and overlapping requests", () =>
  incrementalBuilds(stage.rebuilt));

it("sends only changed bodies until the next complete session image", async () => {
  const call = createCompilerSession(stage.module);
  const entry = "/src/main.voyd";
  const options = {
    workspace: true,
    all_tests: false,
    changes: false,
    check_only: false,
    cache: true,
  };
  const emit = (a: number, b: number, full = false) => {
    const source = `pub fn a() -> i32 = ${a}\npub fn b() -> i32 = ${b}`;
    const request = {
      entry,
      root: "/src",
      files: [{ file: entry, source }],
      packages: [],
      include_tests: false,
      optimize: true,
    };
    return call({
      entryName: full ? "compile_session" : "compile_delta",
      args: [request, stage.normal, options],
      grants: [
        grant.handler("voyd.compiler.sources.read", (control) =>
          control.tail([]),
        ),
      ],
    });
  };
  type Result = { project: { output: { wasm: Uint8Array } } };
  type Delta = {
    changes: Result;
    patched: boolean;
    writes: { offset: number; bytes: Uint8Array }[];
  };
  const { wasm } = ((await emit(61, 11, true)) as Result).project.output;
  expect(wasm.length).toBeGreaterThan(0);
  for (const [a, b] of [
    [62, 11],
    [62, 12],
    [63, 12],
  ] as const) {
    const result = (await emit(a, b)) as Delta;
    expect(result.patched).toBe(true);
    expect(result.changes.project.output.wasm).toHaveLength(0);
    expect(result.writes).toHaveLength(1);
    const { offset, bytes } = result.writes[0]!;
    expect(bytes.length).toBeLessThan(wasm.length);
    wasm.set(bytes, offset);
  }
  expect(await emit(63, 12)).toMatchObject({ patched: true, writes: [] });
  // A client requesting a full image must see every previous overwrite.
  const full = (await emit(63, 12, true)) as Result;
  expect(Buffer.from(full.project.output.wasm).equals(wasm)).toBe(true);
  expect(await emit(63, 13)).toMatchObject({ patched: true });
  // Changing the signed LEB width of a must also flush b's pending bytes.
  const wider = (await emit(64, 13)) as Delta;
  expect(wider).toMatchObject({ patched: false, writes: [] });
  const linked = wider.changes.project.output.wasm;
  expect(linked.length).toBeGreaterThan(wasm.length);
  expect(await runWasm({ wasm: linked, entryName: "a" })).toBe(64);
  expect(await runWasm({ wasm: linked, entryName: "b" })).toBe(13);
});

it("keeps one-shot loads out of both syntax caches", async () => {
  const call = createCompilerSession(stage.module);
  const entry = "/src/main.voyd";
  const request = {
    entry,
    root: "/src",
    files: [{ file: entry, source: "pub fn main() -> i32 = 42" }],
    packages: [],
    include_tests: false,
    optimize: true,
  };
  const check = async (workspace: boolean, cache: boolean) => {
    const options = {
      workspace,
      all_tests: false,
      changes: cache,
      check_only: true,
      cache,
    };
    const result = await call({
      entryName: "compile_session",
      args: [request, stage.normal, options],
      grants: [
        grant.handler("voyd.compiler.sources.read", (control) =>
          control.tail([]),
        ),
      ],
    });
    expect(result).toMatchObject({ project: { output: { success: true } } });
    return call({ entryName: "parse_cache_stats", args: [] });
  };
  // Alternate in a single instance so accidental retention is observable.
  for (const workspace of [true, false]) {
    await check(true, true);
    expect(await check(true, true)).toMatchObject({ parsed: 0 });
    expect(await check(workspace, false)).toMatchObject({ reused: 0 });
    expect(await check(true, true)).toMatchObject({ reused: 0 });
  }
});

it("preserves snapshots and evaluation order when avoiding copies", () =>
  borrowChecks(stage.rebuilt));

it("forwards scalar callbacks through eligible helpers", () =>
  callbackRecords(stage.rebuilt));

it("links runtime strings with and without token relocations", () =>
  runtimeStrings(stage.module, stage.normal));

it("keeps same-named std records distinct across import and specialization order", async () => {
  // Collide with both the host's EntryInfo and the public DirEntry that
  // fs::read_dir constructs after adding the parent directory.
  const archive = utf8(`\0std::archive\0pub obj EntryInfo { offset: i32 }
pub obj DirEntry { info: EntryInfo }`);
  const runtime = concat([
    stage.normal.subarray(0, 8),
    ...wasmSections(stage.normal).map(({ name, bytes, payload }) =>
      name === "voyd.library"
        ? customSection(name, concat([payload, archive]))
        : bytes,
    ),
  ]);
  const sdk = createSelfHostedCompiler({ compiler: stage.module, runtime });
  const saved =
    "pub fn saved(entry: archive::DirEntry) -> archive::DirEntry = entry";
  const list = `use std::io
pub fn list(): fs::Read -> Result<Array<fs::DirEntry>, io::IoError>
  fs::read_dir("content")`;
  const child = { name: "item", is_file: true, is_dir: false };
  const reply = { $variant: "Ok", value: [child] } as const;
  const archived = { info: { offset: 42 } };
  for (const optimizationLevel of ["none", "voyd", "release"] as const) {
    for (const source of [
      ["use std::archive", "use std::fs", saved, list],
      ["use std::fs", "use std::archive", list, saved],
    ]) {
      const build = await sdk.compile({
        source: source.join("\n"),
        optimizationLevel,
      });
      if (!build.success) throw new Error(JSON.stringify(build.diagnostics));
      expect(build.artifact.exports.list.result).toBe(
        "Result<Array<DirEntry>,IoError>",
      );
      expect(build.artifact.exports.saved.result).toBe(
        "std::archive::DirEntry",
      );
      await expect(
        build.run({ entryName: "list", grants: [Read.readDir(() => reply)] }),
      ).resolves.toEqual({
        $variant: "Ok",
        value: [{ parent: "content", ...child }],
      });
      await expect(
        build.run({ entryName: "saved", args: [archived] }),
      ).resolves.toEqual(archived);
    }
  }
});

function compilerFiles(...names: string[]): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => [
      name + ".voyd",
      readFileSync(join(root, "packages/compiler/src", name + ".voyd"), "utf8"),
    ]),
  );
}

function allCompilerFiles() {
  return compilerFiles(
    ...readdirSync(join(root, "packages/compiler/src"))
      .filter((file) => file.endsWith(".voyd"))
      .map((file) => file.slice(0, -5)),
  );
}

function functionBody(wat: string, name: string) {
  return wat
    .split("\n (func ")
    .find((fn) => fn.split("\n", 1)[0]?.includes("::" + name + " "));
}

it("interns recursive types and ordered specializations within one analysis", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const source = String.raw`use src::alternatives::{ Choice, can_cover, choice_group }
use src::callback_types::{ CallbackPrefix, callback_index }
use src::context::register
use src::ids::{ FunctionId, TypeId, declaration_id, function_id, type_id }
use src::kinds::TypeKind
use src::modules::{ Request, link }
use src::semantics::world_for
use src::source::{ SourceFile, decimal, origin }
use src::specializations::{ for_templates, remember_function, remember_type, specializations, specialized }
use src::type_identity::same_type
use src::types::{ Field, Types, describe, descriptor, for_probe, put_type, type_at, type_count, type_for, type_present, types_for }
use src::unification::{ Equation, Search, solutions }

fn constraints(types: Types) -> void
  // The last term can only fit by displacing one of the first two.
  let a = Choice { formal: "T", possible: [0, 1], priority: 0 }
  let b = Choice { formal: "U", possible: [1, 2], priority: 0 }
  assert(can_cover([a, b, a], 3))
  assert(not can_cover([a, a, a], 3))
  assert(can_cover([a, a, a, b], 3))
  let closed = choice_group([a, b, a], ["A", "B", "C"])
  let flexible = choice_group([a, b, a], ["A", "B", "C"], concrete: false)
  assert(not closed.advance(0).available(0) and closed.available(0))
  assert(flexible.advance(0).available(0))
  let search = Search { generics: ["T", "U"], bounds: [], evidence: [], keys: [], limit: 0, depth: 0 }
  let fixed = Equation { formal: "Box<T>", actual: "Box<i32>" }
  let alternatives = Equation {
    formal: "#union<Box<T>,Box<U>>", actual: "#union<Box<bool>,Box<i32>>"
  }
  let empty = Dict<String, String>()
  let direct = solutions(types, search, equations: [fixed], bindings: empty)
  assert(direct.len() == 1 and direct.at(0)["T"] == Some { value: "i32" })
  // Positional constraints introduced by a match must settle before
  // trying either witness, regardless of the original equation order.
  for equations in [[fixed, alternatives], [alternatives, fixed]]:
    let rows = solutions(types, search, equations: equations, bindings: empty)
    assert(rows.len() == 1 and rows.at(0)["U"] == Some { value: "bool" })
  assert(solutions(types, search, equations: [alternatives], bindings: empty).len() == 2)
  var first = search
  first.limit = 1
  assert(solutions(types, first, equations: [alternatives], bindings: empty).len() == 1)
  // A nested match can bind U before a different term determines W.
  // Check the dependent bound and the argument evidence independently.
  let nested = Equation {
    formal: "#union<Box<#union<T,U>>,Other<W,X>,Y>",
    actual: "#union<i64,Other<bool,i32>,Box<#union<bool,i32>>>"
  }
  var wide = Search {
    generics: ["T", "U", "W", "X", "Y"], keys: [], limit: 0, depth: 0,
    bounds: [Equation { formal: "T", actual: "i32" }, Equation { formal: "U", actual: "W" }],
    evidence: [Equation { formal: "Y", actual: "i64" }]
  }
  let rows = solutions(types, wide, equations: [nested], bindings: empty)
  assert(rows.len() == 1 and rows.at(0)["U"] == Some { value: "bool" })
  wide.evidence.push(Equation { formal: "X", actual: "bool" })
  assert(solutions(types, wide, equations: [nested], bindings: empty).is_empty())
  assert(empty.is_empty())

fn shared_prefix() -> void
  let owner = declaration_id(0)
  let other = declaration_id(1)
  var index = specializations<TypeId>()
  var functions = specializations<FunctionId>()
  var names = Dict<String, i32>().set("i32", 0)
  let pending = ["i32", "Node"]
  remember_type(~index, owner, args: pending, names: names, target: type_id(90))
  remember_type(~index, owner, args: ["Node"], names: names, target: type_id(91))
  names["Node"] = 1
  for i in 0..<32:
    let name = "T" + decimal(i)
    names[name] = i + 2
    let args = ["i32", name, "i32"]
    remember_type(~index, owner, args: args, names: names, target: type_id(i))
    remember_type(~index, other, args: args, names: names, target: type_id(i + 32))
    remember_function(~functions, owner, args: args, names: names, target: function_id(i))
  let shared = for_templates(functions)
  var trial = shared
  let fresh = ["Node", "T1"]
  remember_function(~trial, owner, args: fresh, names: names, target: function_id(80))
  remember_function(~trial, other, args: ["abstract"], names: names, target: function_id(81))
  assert(specialized(trial, owner, args: fresh, names: names) == 80)
  assert(specialized(trial, other, args: ["abstract"], names: names) == 81)
  assert(specialized(functions, owner, args: fresh, names: names) == -1)
  assert(specialized(shared, other, args: ["abstract"], names: names) == -1)
  for i in 0..<32:
    let name = "T" + decimal(i)
    let args = ["i32", name, "i32"]
    assert(specialized(index, owner, args: args, names: names) == i)
    assert(specialized(trial, owner, args: args, names: names) == i)
    assert(specialized(index, other, args: args, names: names) == i + 32)
    assert(specialized(index, owner, args: ["i32", name], names: names) == -1)
    assert(specialized(index, owner, args: ["i32", "i32", name], names: names) == -1)
  assert(specialized(index, owner, args: pending, names: names) == 90)
  assert(specialized(index, owner, args: ["Node"], names: names) == 91)

fn resolve(~types: Types, spelling: String) -> String
  type_for(~types, spelling, module: types.graph.entry, span: origin("/src/model.voyd"))

fn callback_paths(initial: Types) -> void
  var types = initial
  let make = descriptor("#fn<Next>", kind: TypeKind::Function {}, name: "#fn", args: ["Next"])
  put_type(~types, make)
  var holder = descriptor("Holder", kind: TypeKind::Object {}, name: "Holder")
  holder.fields.push(Field { name: "make", ty: make.id, visible: true, optional: false, doc: "" })
  put_type(~types, holder)
  let shared = Ref<Optional<CallbackPrefix>>(None {})
  let base = callback_index(for_probe(types), shared: shared)
  assert(base.contains("Holder") and base.paths("Holder") is None)
  let owner = Field { name: "owner", ty: "Holder", visible: true, optional: false, doc: "" }
  // A private type can inherit a callback. Only Next closes the
  // factory's return path through an existing type.
  for name in ["Other", "Next", "Other"]:
    var trial = for_probe(types)
    var child = descriptor(name, kind: TypeKind::Object {}, name: name)
    child.fields.push(owner)
    put_type(~trial, child)
    let index = callback_index(trial, shared: shared)
    assert(index.contains(name))
    if name == "Next":
      assert(index.paths("Holder") == Some { value: [".make.().owner"] })
    else:
      assert(index.paths("Holder") is None and not index.contains("Next"))
  var replaced = for_probe(types)
  put_type(~replaced, descriptor("Holder", kind: TypeKind::Object {}, name: "Holder"))
  assert(not callback_index(replaced, shared: shared).contains("Holder"))

pub fn main() -> i32
  shared_prefix()
  let file = "/src/model.voyd"
  let source = "#!no_prelude\nobj Node<T> { next: Node<T> }\nobj Pair<A, B> { x: A, y: B }\nobj Other<A, B> { x: A, y: B }\ntype Alias<T> = Pair<i32, T>\ntype Left = { x: i32, y: bool }\ntype Right = { y: bool, x: i32 }\nfn first<A, B>(a: A, b: B) -> A = a"
  let graph = link(Request { entry: file, root: "/src", files: [SourceFile { file, source }],
    packages: [], include_tests: false, optimize: true }, [])
  var w = world_for(graph)
  callback_paths(w.types)
  constraints(w.types)
  let node = resolve(~w.types, "Node<i32>")
  assert(describe(w.types, node).fields.at(0).ty == node)
  let pair = resolve(~w.types, "Pair<i32,bool>")
  let other = resolve(~w.types, "Other<i32,bool>")
  let repeated = resolve(~w.types, "Pair<i32,i32>")
  let reverse = resolve(~w.types, "Pair<bool,i32>")
  assert(not same_type(w.types, pair, other: other))
  assert(pair != repeated and pair != reverse)
  let count = w.types.order.len()
  assert(resolve(~w.types, "Alias<bool>") == pair)
  assert(resolve(~w.types, "Pair<i32,bool>") == pair and w.types.order.len() == count)
  // Template checks share the closed types. A recursive reservation
  // and the completed descriptor must use one private slot.
  var probe = for_probe(w.types)
  var sibling = for_probe(w.types)
  let temporary = resolve(~probe, "Node<bool>")
  assert(resolve(~probe, "Node<bool>") == temporary and type_count(probe) == count + 1)
  assert(type_at(probe, type_id(count)).fields.at(0).ty == temporary)
  assert(resolve(~probe, "Pair<i32,bool>") == pair)
  assert(not type_present(w.types, temporary) and not type_present(sibling, temporary))
  let alias = resolve(~sibling, "Alias<f64>")
  assert(type_at(sibling, type_id(count)).id == alias and not type_present(probe, alias))
  let left = resolve(~w.types, "Left")
  let right = resolve(~w.types, "Right")
  assert(left != right and same_type(w.types, left, other: right))
  // The handle is local. Resolving in a different order moves the
  // descriptor without changing its stable name or argument order.
  var separate = types_for(graph)
  assert(resolve(~separate, "Pair<i32,bool>") == pair)
  let index = separate.table[pair] ?? -1
  assert(index != (w.types.table[pair] ?? -1))
  let info = type_at(separate, type_id(index))
  assert(info.id == pair and info.args == ["i32", "bool"])
  let decl = declaration_id(graph.declarations.len() - 1)
  var scope = Dict<String, String>().set("A", "i32").set("B", "bool")
  let one = register(~w, decl, bindings: scope)
  scope["B"] = "String"
  let two = register(~w, decl, bindings: scope)
  scope["B"] = "bool"
  assert(one.index != two.index and register(~w, decl, bindings: scope) == one)
  assert(w.targets.len() == 2 and w.types.diagnostics.is_empty() and separate.diagnostics.is_empty())
  42`;
  const result = await compiler.compile({
    files: allCompilerFiles(),
    source,
    optimizationLevel: "voyd",
    emitWasmText: true,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  await expect(result.run({ entryName: "main" })).resolves.toBe(42);
  const lookup = functionBody(result.wasmText!, "types::describe");
  expect(lookup).toContain("call $table.item.i32");
  // Check the handle before borrowing the mutable table. Otherwise the
  // first argument of type_key is a snapshot of the entire table.
  expect(functionBody(result.wasmText!, "types::instantiate")).toMatch(
    /::types::type_key\s+\(call \$read\b/,
  );
  expect(
    functionBody(result.wasmText!, "types::type_at")?.split("\n", 1)[0],
  ).toContain("(param $1 i32)");
}, 30_000);

it("emits the same nominal types and operation IDs across file and session order", async () => {
  const a = await loadSelfHostedCompiler(stage.rebuilt);
  const b = await loadSelfHostedCompiler(stage.rebuilt, {
    compilerCache: "none",
  });
  const source = `use src::left::{ Token as Left, Alias, read }
use src::right::{ Token as Right, value }

@effect(id: "voyd.tests.clock")
pub trait Clock
  @operation(id: "voyd.tests.clock.tick")
  resume fn tick(self) -> i32

pub fn next(): Clock -> i32 = Clock::tick()

pub fn main() -> i32
  let left: Alias = Left { x: 40 }
  let right = Right { x: 2 }
  read(left) + value(right)`;
  const left = `pub obj Token<T> { x: T }
pub type Alias = Token<i32>
pub fn read(t: Alias) -> i32 = t.x`;
  const right = `pub obj Token<T> { x: T }
pub fn value(t: Token<i32>) -> i32 = t.x`;
  const forward = { source, files: { left, right } };
  const reversed = { source, files: { right, left } };
  const wrong = source.replace("read(left)", "read(right)");
  const error = await a.analyze({ ...forward, source: wrong });
  expect(error.diagnostics[0]?.message).toMatch(/Token/);
  expect(error.diagnostics).toEqual(
    (await b.analyze({ ...reversed, source: wrong })).diagnostics,
  );
  const inspection = await a.analyze(forward);
  expect(inspection.diagnostics).toEqual([]);
  expect(inspection.view).toEqual((await b.analyze(reversed)).view);
  expect(
    inspection.view?.types
      .filter((t) => t.name === "Token")
      .map((t) => t.id)
      .sort(),
  ).toEqual(["src::left::Token<i32>", "src::right::Token<i32>"]);
  expect(inspection.view?.operations).toMatchObject([
    { id: "voyd.tests.clock.tick" },
  ]);
  const one = await a.compile(forward);
  const two = await b.compile(reversed);
  if (!one.success || !two.success)
    throw new Error(JSON.stringify([one.diagnostics, two.diagnostics]));
  expect(Buffer.from(one.wasm).equals(two.wasm)).toBe(true);
  await expect(one.run({ entryName: "main" })).resolves.toBe(42);
});

it("restores the checker after a partial pattern, propagation and abandonment", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const files = allCompilerFiles();
  // Run the actual checker against one reusable Body. A fresh analysis
  // would hide a leaked local or the wrong parent scope.
  const source = String.raw`use src::context::{ Body, binding, body_for, leave_scope, push_binding, register }
use src::diagnostics::DiagnosticCode
use src::ids::declaration_id
use src::modules::{ Request, link }
use src::parser::parse
use src::semantics::{ check, world_for }
use src::source::SourceFile
use src::tree::PackedBody

trait Stop
  resume fn stop(self) -> i32

fn interrupted(~b: Body, ~trace: i32, input: Result<i32, i32>): Stop -> Result<i32, i32>
  let count = b.local_count()
  let parent = b.scope
  try
    b.scope = count
    let saved = b.local_at(0)
    push_binding(~b, saved)
    let inner = b.local_count()
    try
      b.scope = inner
      push_binding(~b, saved)
      let value = input?
      Ok { value: value + Stop::stop() }
    finally:
      leave_scope(~b, count: inner, parent: count)
      trace = trace * 10 + b.local_count()
  finally:
    leave_scope(~b, count: count, parent: parent)
    trace = trace * 10 + b.local_count()

pub fn main() -> i32
  let file = "/src/sample.voyd"
  let source = "#!no_prelude\nfn sample(seed: i32) -> i32\n  match (seed, seed)\n    (leak, leak): 0\n  if true:\n    let leak = 40\n    return leak + seed\n  accept(let leak = 1)\n  let other = accept\n  other(let leak = 2)\n  seed\nfn accept(x: void) -> i32 = 1"
  let request = Request {
    entry: file, root: "/src", files: [SourceFile { file, source }],
    packages: [], include_tests: false, optimize: true
  }
  var w = world_for(link(request, []))
  assert(w.types.diagnostics.is_empty())
  let id = register(~w, declaration_id(0), bindings: Dict<String, String>())
  let target = w.targets.at(id.index)
  // Check the same body the parser returned, including nested patterns
  // and source locations. Two readers must start at the same root.
  let parsed = parse(request.files.at(0), module: "src::sample").parsed
  assert(target.decl.body is PackedBody)
  assert(target.decl.expression() == parsed.declarations.at(0).expression())
  let items = target.decl.expression().items
  var b = body_for(target)
  check(~w, ~b, e: items.at(0))
  assert(w.types.diagnostics.len() == 1)
  let issue = w.types.diagnostics.at(0)
  assert(issue.code is DiagnosticCode::Match and issue.message == "Duplicate pattern binding leak")
  assert(issue.span == items.at(0).items.at(1).items.at(1).span)
  assert(b.scope == 0 and b.local_count() == 1 and binding(b, "leak") == -1)
  w.types.diagnostics.clear()
  let slots = b.local_types().len()
  check(~w, ~b, e: items.at(1), discard: true)
  assert(b.local_types().len() > slots and b.scope == 0 and b.local_count() == 1)
  var trace = 0
  let failure = try
    interrupted(~b, ~trace, Err { error: 17 })
  Stop::stop(resume):
    Ok { value: 0 }
  assert(failure is Err and failure.error == 17)
  assert(trace == 21 and b.scope == 0 and b.local_count() == 1)
  let stopped = try
    interrupted(~b, ~trace, Ok { value: 0 })
  Stop::stop(resume):
    Err { error: 19 }
  assert(stopped is Err and stopped.error == 19)
  assert(trace == 2121 and b.scope == 0 and b.local_count() == 1)
  check(~w, ~b, e: items.at(2), discard: true)
  assert(binding(b, "leak") == -1)
  check(~w, ~b, e: items.at(3), discard: true)
  check(~w, ~b, e: items.at(4), discard: true)
  assert(binding(b, "leak") == -1 and binding(b, "other") == 1)
  let result = check(~w, ~b, e: items.at(5), want: "i32")
  assert(w.types.diagnostics.is_empty() and result.ty == "i32")
  42`;
  const result = await compiler.compile({
    files,
    source,
    optimizationLevel: "voyd",
    emitWasmText: true,
    explainCosts: true,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  await expect(result.run({ entryName: "main" })).resolves.toBe(42);
  for (const name of [
    "semantics::check_block",
    "branches::loop_over",
    "patterns::match_cases",
  ]) {
    const body = functionBody(result.wasmText!, name);
    expect(result.costs).toContainEqual(
      expect.objectContaining({
        kind: "closure",
        certainty: "avoided",
        owner: "src::" + name,
        reason: expect.stringContaining("panic guard"),
      }),
    );
    expect(body).toMatch(/call \$guardFinally/);
    expect(body).toMatch(
      /call \$leaveFinally[\s\S]*call \$fn\.\d+\.src::\w+::\$finally/,
    );
    expect(body).not.toMatch(
      /control\.finally|pushFrame|op\.closure|op\.(guard|leave)_finally/,
    );
  }
}, 30_000);

it("keeps the real scanner's changing token kind in a scalar local", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const files = compilerFiles(
    "lexer",
    "source",
    "diagnostics",
    "identifiers",
    "unicode_ranges",
  );
  const imports = `use src::lexer::{ TokenKind, lex, matches_spelling }
use src::source::SourceFile
`;
  const incomplete = await compiler.analyze({
    files,
    source:
      imports +
      `
pub fn main(kind: TokenKind) -> i32
  match kind
    Syntax: 0`,
  });
  expect(incomplete.diagnostics[0]).toMatchObject({
    code: "match",
    phase: "type",
    severity: "error",
    message: expect.stringMatching(/Non-exhaustive match.*TokenKind::/),
  });

  const source =
    imports +
    String.raw`
pub fn main() -> i32
  let source = "//! file\r\n/// 🍏\r\nπ 'if' = 42 \"if\""
  let result = lex(SourceFile { file: "sample", source })
  assert(result.diagnostics.is_empty())
  let tokens = result.tokens
  let first = tokens.at(0)
  assert(first.kind is TokenKind::Word and first.text == "π")
  assert(first.doc == "🍏" and first.module_doc == "file")
  assert(first.span.start == 18 and first.span.end == 19 and first.line == 3)
  let quoted = tokens.at(1)
  assert(quoted.kind is TokenKind::Quoted and quoted.text == "if")
  assert(not matches_spelling(quoted.kind))
  assert(tokens.at(2).kind is TokenKind::Syntax)
  let number = tokens.at(3)
  assert(number.kind is TokenKind::Number and number.text == "42")
  assert(matches_spelling(number.kind))
  assert(tokens.at(5).kind is TokenKind::Piece)
  assert(tokens.at(7).kind is TokenKind::Eof)
  42

pub fn spellings(source: String) -> Array<String>
  let result = lex(SourceFile { file: "sample", source })
  assert(result.diagnostics.is_empty())
  var words = Array<String>()
  for item in result.tokens:
    if item.kind is TokenKind::Word:
      words.push(item.text)
  words`;
  for (const optimizationLevel of ["none", "voyd"] as const) {
    const result = await compiler.compile({
      files,
      source,
      optimizationLevel,
      emitWasmText: optimizationLevel === "voyd",
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    await expect(result.run({ entryName: "main" })).resolves.toBe(42);
    // Matching endpoints and byte counts can hide different interiors.
    const words = Array(32)
      .fill(["name", "nine", "nine", "πaδ", "πbδ", "πaδ"])
      .flat();
    await expect(
      result.run({ entryName: "spellings", args: [words.join(" ")] }),
    ).resolves.toEqual(words);
    if (optimizationLevel !== "voyd") continue;
    const wat = result.wasmText!;
    expect(
      functionBody(wat, "lexer::matches_spelling")?.split("\n", 1)[0],
    ).toContain("(param $0 i32)");
    expect(functionBody(wat, "lexer::emit")?.split("\n", 1)[0]).toContain(
      "(param $1 i32)",
    );
    const scan = functionBody(wat, "lexer::scan");
    expect(scan).toBeDefined();
    expect(scan).not.toContain("call $cell");
  }
});

it("projects syntax, checked categories and continuation modes onto the host schema", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const source = `pub trait Clock
  fn read(self) -> i32
  resume fn stop(self) -> i32

/// Read a clock.
pub fn main(): Clock -> i32 = Clock::read() + Clock::stop()`;
  const parsed = await compiler.parse({ file: "clock.voyd", source });
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.declarations).toMatchObject([
    { kind: "trait", name: "Clock" },
    { kind: "requirement", name: "read", resume: false },
    { kind: "requirement", name: "stop", resume: true },
    {
      kind: "fn",
      name: "main",
      doc: "Read a clock.",
      body: { kind: "binary", name: "+" },
    },
  ]);
  const { view, diagnostics } = await compiler.analyze({ source });
  expect(diagnostics).toEqual([]);
  expect(view?.operations).toMatchObject([
    { label: expect.stringMatching(/Clock::read$/), mode: "tail" },
    { label: expect.stringMatching(/Clock::stop$/), mode: "resume" },
  ]);
  expect(view?.types.find((ty) => ty.name === "Clock")?.kind).toBe("trait");
  expect(
    view?.functions.find((fn) => fn.exports.includes("main"))?.body,
  ).toMatchObject({
    kind: "binary",
    name: "+",
    args: [{ kind: "runtime" }, { kind: "runtime" }],
  });
});

it("checks LEB widths, relocations and little-endian constant bytes", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const files = compilerFiles(
    "source",
    "binary",
    "runtime_schema",
    "relocations",
    "float_literal",
  );
  const source = `use src::binary::{ float_bytes, leb, read_blob, signed, unsigned, word }
use src::float_literal::float_bits
use src::relocations::references

pub fn index(bytes: Bytes) -> i32
  var pos = 0
  let value = leb(bytes, ~pos)
  assert(pos == bytes.len())
  value

pub fn blob(bytes: Bytes) -> Bytes
  var pos = 0
  read_blob(bytes, ~pos)

pub fn indices(n: i32) -> Bytes
  var out = ByteBuffer()
  unsigned(~out, n)
  word(~out, n)
  out.as_bytes()

pub fn immediate(n: i64) -> Bytes
  var out = ByteBuffer()
  signed(~out, n)
  out.as_bytes()

pub fn floating(text: String, single: bool, negative: bool) -> Bytes
  let magnitude = float_bits(text, narrow: single)
  var out = ByteBuffer()
  if magnitude >= 0i64:
    float_bytes(~out, magnitude, single: single, negative: negative)
  out.as_bytes()

pub fn offset(bytes: Bytes) -> i32
  let refs = references(bytes, program: false)
  assert(refs.calls.len() == 1)
  refs.calls.at(0)
`;
  const bytes = (...items: number[]) => Uint8Array.from(items);
  for (const optimizationLevel of ["none", "voyd"] as const) {
    const result = await compiler.compile({ source, files, optimizationLevel });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    const run = (entryName: string, ...args: unknown[]) =>
      result.run({ entryName, args });
    await expect(run("indices", 128)).resolves.toEqual(
      bytes(0x80, 1, 0x80, 0, 0, 0),
    );
    await expect(run("indices", 0x7fffffff)).resolves.toEqual(
      bytes(0xff, 0xff, 0xff, 0xff, 7, 0xff, 0xff, 0xff, 0x7f),
    );
    await expect(run("indices", -1)).rejects.toThrow(/overflow/);
    await expect(run("index", bytes(0xff, 0xff, 0xff, 0xff, 7))).resolves.toBe(
      0x7fffffff,
    );
    // A relocated function index can keep its old width. An extra sixth
    // byte and a fifth byte with out-of-domain bits both have to fail.
    await expect(run("index", bytes(0x81, 0x80, 0x80, 0x80, 0))).resolves.toBe(
      1,
    );
    for (const tail of [[8], [0x80, 0]]) {
      await expect(
        run("index", bytes(0x80, 0x80, 0x80, 0x80, ...tail)),
      ).rejects.toThrow(/LEB128 index/);
    }
    await expect(run("index", bytes(0x80))).rejects.toThrow(/bounds/);
    await expect(run("blob", bytes(3, 1))).rejects.toThrow(/bounds/);
    for (const [n, expected] of [
      [63n, bytes(63)],
      [64n, bytes(0xc0, 0)],
      [-64n, bytes(64)],
      [-65n, bytes(0xbf, 0x7f)],
    ] as const) {
      await expect(run("immediate", n)).resolves.toEqual(expected);
    }
    const min = bytes(...Array(9).fill(0x80), 0x7f);
    await expect(run("immediate", -(1n << 63n))).resolves.toEqual(min);
    // No locals, i64.const, call with a padded index, end.
    await expect(
      run("offset", bytes(0, 0x42, ...min, 0x10, 0x81, 0, 0x0b)),
    ).resolves.toBe(13);
    for (const text of [
      "-0.0",
      "-1e-500",
      "5e-324",
      "1.401298464324817e-45",
      "1.000000059604644775390625",
      "1.000000178813934326171875",
      "3.4028235677973366e38",
      "1.7976931348623157e308",
      "1e309",
      // Contextual float literals can exceed u64. The last bit breaks a tie.
      "0x10000000000000800000000000",
      "0x10000000000000800000000001",
      "0b1" + "0".repeat(52) + "1" + "0".repeat(70) + "1",
      "0x" + "f".repeat(256),
      "0b1" + "0".repeat(1024),
    ]) {
      for (const single of [true, false]) {
        const n = single ? Math.fround(Number(text)) : Number(text);
        const expected = Buffer.alloc(
          Number.isFinite(n) ? (single ? 4 : 8) : 0,
        );
        if (expected.length) {
          if (single) expected.writeFloatLE(n);
          else expected.writeDoubleLE(n);
        }
        await expect(
          run("floating", text, single, text.startsWith("-")),
        ).resolves.toEqual(Uint8Array.from(expected));
      }
    }
  }
});

it("keeps compiler IDs, graph vertices and source coordinates distinct", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  const files = compilerFiles("ids", "call_graph", "source");
  const imports = `use src::ids::all
use src::call_graph::{ activate, body, edge, empty_seeds, family_vertex, solve }
use src::source::{ ByteOffset, Utf16Offset, position_at, source_span, text_slice }
`;
  for (const [expected, actual] of [
    ["FunctionId", "LocalSlot { index: 0 }"],
    ["VertexId", "FunctionId { index: 0 }"],
    ["DeclarationId", "TypeId { index: 0 }"],
    ["FunctionId", "DeclarationId { index: 0 }"],
    ["ModuleId", 'SymbolId { key: "a" }'],
    ["Utf16Offset", "ByteOffset { index: 0 }"],
  ] as const) {
    const analysis = await compiler.analyze({
      files,
      source:
        imports +
        `fn wrong() -> ${expected} = ${actual}\npub fn main() -> i32 = 0`,
    });
    expect(analysis.diagnostics[0]).toMatchObject({
      phase: "type",
      message: expect.stringMatching(
        new RegExp(expected + ".*" + actual.split(" ")[0]),
      ),
    });
  }

  const source =
    imports +
    `
fn label(scope: ModuleId) -> SymbolId
  SymbolId { key: scope.path + "::value" }

pub fn main() -> i32
  let name = label(ModuleId { path: "src" })
  assert(name.key == "src::value")
  let caller = function_id(0)
  let target = function_id(1)
  var vertices = Dict<i32, i32>()
  let family = family_vertex(~vertices, -1, functions: 2)
  assert(family.index == 2)
  assert(family_vertex(~vertices, -1, functions: 2).index == 2 and vertices.len() == 1)
  var seeds = empty_seeds()
  activate(~seeds, body(target))
  let graph = solve([edge(body(caller), family, indirect: true), edge(family, body(target))], seeds, functions: 2, size: 3)
  assert(graph.at(0) and graph.at(1) and graph.at(2))
  let witness: Eq<FunctionId> = caller
  assert(witness.eq(other: FunctionId { index: 0 }))
  var slots = Dict<FunctionId, LocalSlot>()
  slots[caller] = local_slot(41)
  slots[target] = local_slot(7)
  let slot = slots[FunctionId { index: 0 }] ?? panic("missing slot")

  let text = "π🍏x"
  let bytes = text.to_bytes()
  assert(position_at(bytes, ByteOffset { index: -1 }) is None)
  assert(position_at(bytes, ByteOffset { index: 1 }) is None)
  assert(position_at(bytes, ByteOffset { index: 3 }) is None)
  assert(position_at(bytes, ByteOffset { index: 8 }) is None)
  let begin = ByteOffset { index: 2 }
  let end = ByteOffset { index: 6 }
  assert(text_slice(text, begin, end: end) == "🍏")
  let a = position_at(bytes, begin) ?? panic("missing start")
  let b = position_at(bytes, end) ?? panic("missing end")
  let span = source_span("test", a, end: b)
  assert(span.start == 1 and span.end == 3)
  type_id(1)
  type_id(slot.index).index + 1`;
  for (const optimizationLevel of ["none", "voyd"] as const) {
    const result = await compiler.compile({
      files,
      source,
      optimizationLevel,
      emitWasmText: optimizationLevel === "voyd",
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    await expect(result.run({ entryName: "main" })).resolves.toBe(42);
    if (!result.wasmText) continue;
    const body = (name: string) => functionBody(result.wasmText!, name);
    const graph = body("call_graph::components");
    expect(body("call_graph::family_vertex")?.split("\n", 1)[0]).toContain(
      "(result i32)",
    );
    expect(body("call_graph::family_vertex")).not.toContain("struct.new");
    expect(graph).toContain("call $array.append.i32");
    expect(graph).toContain("call $array.item.i32");
    expect(graph).not.toMatch(/struct.new|array\.(?:append|item)\.eqref/);
    expect(body("type_id")?.split("\n", 1)[0]).toContain("(result i32)");
    expect(body("label")).toBeDefined();
    expect(body("label")).not.toContain("struct.new");
  }
});

it("rechecks reused modules and reports UTF-16 source spans", async () => {
  const { rebuilt, measured } = stage;
  // A changed input must be rechecked even when the module is reused.
  const compiler = await loadSelfHostedCompiler(rebuilt);
  const doc = "🧭".repeat(70);
  const utility = `/// ${doc}\r\npub fn answer() -> i32 = 42`;
  const options = {
    entryPath: "main.voyd",
    files: {
      "main.voyd": "use src::util::answer\npub fn main() -> i32 = answer()",
      "util.voyd": utility,
    },
  };
  const program = await compiler.compile(options);
  if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
  const inspection = await compiler.analyze(options);
  expect(inspection.diagnostics).toEqual([]);
  expect(inspection.sources).toEqual(program.analysis.sources);
  expect(inspection.modules).toEqual(program.analysis.modules);
  // Inspection returns ordinary records. A fresh build uses the bulk
  // index, including UTF-16 positions longer than one LEB128 byte.
  const file = Object.keys(program.analysis.modules).find((path) =>
    path.endsWith("/util.voyd"),
  )!;
  const utilityModule = program.analysis.modules[file]!;
  expect(utilityModule.declarations[0]).toMatchObject({
    name: "answer",
    doc,
    name_span: {
      start: utility.indexOf("answer"),
      end: utility.indexOf("answer") + "answer".length,
    },
  });
  expect(JSON.stringify(utilityModule)).toBe(
    JSON.stringify(inspection.modules[file]),
  );
  expect(
    inspection.view?.functions.some((f) => f.exports.includes("main")),
  ).toBe(true);
  const source = "// 😀\r\npub fn π({café x: i32}) -> i32 = x";
  const parsed = await compiler.parse({ file: "unicode.voyd", source });
  const declaration = parsed.declarations[0]!;
  expect(parsed.diagnostics).toEqual([]);
  expect(declaration.params[0]?.label).toBe("café");
  expect(declaration.name_span).toEqual({
    file: "unicode.voyd",
    start: source.indexOf("π"),
    end: source.indexOf("π") + 1,
  });
  const unfinished = 'pub fn name() = "😀 ${items[2';
  const partial = await compiler.parse({
    file: "editing.voyd",
    source: unfinished,
  });
  expect(partial.diagnostics[0]).toMatchObject({
    code: "parse",
    phase: "parse",
    severity: "error",
    span: {
      file: "editing.voyd",
      start: unfinished.indexOf("["),
      end: unfinished.indexOf("[") + 1,
    },
    expectedEnd: "]",
  });
  const invalid = await compiler.compile({
    ...options,
    files: {
      ...options.files,
      "util.voyd": "pub fn answer() -> i32 = false",
    },
  });
  expect(invalid.success).toBe(false);
  expect(invalid.diagnostics[0]?.span.file).toMatch(/\/util\.voyd$/);
  await expect(program.run({ entryName: "main" })).resolves.toBe(42);

  expect(() =>
    createSelfHostedCompiler({
      compiler: program.module,
      runtime: measured,
    }),
  ).toThrow(/Missing compiler entry/);
});

it("preserves the ABI, counters and checked call locations through Binaryen", async () => {
  const compiler = await loadSelfHostedCompiler(stage.rebuilt);
  // Release and the legacy optimize flag use the same post-link step.
  // Each caller has repeated mapped calls with the same signature.
  // Targets and source locations must stay local to each caller.
  const sourceProgram = {
    source: `fn inc(n: i32) -> i32 = n + 1
pub fn main(n: i32) -> i32
  let value = inc(inc(n))
  value
pub fn bounds(n: i32) -> i32
  "a".to_bytes().at(n)
pub fn element(n: i32) -> String
  var labels = Array<String>(capacity: 8)
  labels.push("first")
  labels.at(n)
pub fn assign(n: i32) -> String
  var labels = ["first"]
  labels[n] = "new"
  labels.at(0)
pub fn assign_number(n: i32) -> i32
  var numbers = [1]
  numbers[n] = 2
  numbers.at(0)
fn dec(n: i32) -> i32 = n - 1
pub fn back(n: i32) -> i32
  let value = dec(dec(n))
  value`,
    emitWasmText: true,
    instrument: true,
  };
  const [linked, release, legacy] = await Promise.all([
    compiler.compile({ ...sourceProgram, optimizationLevel: "voyd" }),
    compiler.compile({ ...sourceProgram, optimizationLevel: "release" }),
    compiler.compile({ ...sourceProgram, optimize: true }),
  ]);
  if (!linked.success || !release.success || !legacy.success)
    throw new Error("Failed to build the post-link fixture");
  expect(release.wasm).toEqual(legacy.wasm);
  expect(release.wasm).not.toEqual(linked.wasm);
  expect(release.wasmText).toContain("::main ");
  expect(release.wasmText).not.toBe(linked.wasmText);
  expect(WebAssembly.Module.imports(release.module)).toEqual([]);
  const sections = (mod: WebAssembly.Module, name: string) =>
    WebAssembly.Module.customSections(mod, name).map((s) => new Uint8Array(s));
  expect(sections(release.module, ABI_SECTION)).toEqual(
    sections(linked.module, ABI_SECTION),
  );
  expect(sections(release.module, "sourceMappingURL")).toHaveLength(1);
  const call = { entryName: "main", args: [40] };
  const measurement = await release.measure(call);
  expect(measurement.value).toBe(42);
  expect(measurement).toEqual(await linked.measure(call));
  expect(await release.run({ entryName: "back", args: [42] })).toBe(40);
  for (const [entryName, argument, location] of [
    ["main", 2147483647, "3:19"],
    ["main", 2147483646, "3:15"],
    ["back", -2147483648, "21:19"],
    ["back", -2147483647, "21:15"],
    ["bounds", 2, "6:3"],
    ["element", -1, "10:3"],
    ["element", 1, "10:3"],
    ["assign", -1, "13:3"],
    ["assign", 1, "13:3"],
    ["assign_number", -1, "17:3"],
    ["assign_number", 1, "17:3"],
  ] as const) {
    const error = await captureWasmFailure(() =>
      release.run({ entryName, args: [argument] }),
    );
    expect(formatVoydStack(error, release.wasm)).toContain(
      "main.voyd:" + location + ")",
    );
  }
});

it("rejects a substituted compiler, a damaged measurement object and invalid manifests before publication", async () => {
  const { file, other, rebuilt, bytes, normal } = stage;
  for (const [name, replacement, message] of [
    ["stage3.wasm", normal, /selected compiler has changed/],
    ["runtime-instrumented.wasm", normal, /instrumented runtime has changed/],
    ["build.json", "{", /Malformed compiler manifest/],
    ["build.json", "{}", /Incomplete compiler manifest/],
  ] as const) {
    const path = join(dir, name);
    const original = readFileSync(path);
    try {
      writeFileSync(path, replacement);
      await expect(loadSelfHostedCompiler(file)).rejects.toThrow(message);
      expect(() => run(bootstrap, "--from", file, "--out", other)).toThrow(
        message,
      );
    } finally {
      writeFileSync(path, original);
    }
    expect(readFileSync(rebuilt).equals(bytes)).toBe(true);
    expect(readFileSync(join(other, "runtime.wasm")).equals(normal)).toBe(true);
  }
  const measured = join(dir, "runtime-instrumented.wasm");
  rmSync(measured);
  try {
    expect(() => run(bootstrap, "--from", file, "--out", other)).toThrow(
      /Missing runtime-instrumented.*Restore the compiler/,
    );
    await expect(loadSelfHostedCompiler(file)).rejects.toThrow(
      /Missing runtime-instrumented/,
    );
  } finally {
    writeFileSync(measured, stage.measured);
  }
});

it("rejects a mismatched runtime without replacing the last good stage", async () => {
  const { file, bytes, module, measured, other, rebuilt } = stage;
  const compiler = await loadSelfHostedCompiler(rebuilt);
  const version = await compiler.run({
    wasm: module,
    entryName: "runtime_object_version",
    args: [],
  });
  expect(version).toBe(
    JSON.parse(readFileSync(join(dir, "build.json"), "utf8"))
      .runtimeObjectVersion,
  );
  expect(
    await compiler.run({
      wasm: module,
      entryName: "runtime_layout_capacity",
      args: [],
    }),
  ).toBe(1 << 16);
  // The v3 bootstrap seed uses linker format 2. Its own compiler and
  // runtime must remain usable together across the format transition.
  const seed = join(root, "packages/compiler/seed/v3");
  const previous = await loadSelfHostedCompiler(join(seed, "compiler.wasm"));
  const built = await previous.compile({
    source:
      "pub obj Pair { x: i32, y: i32 }\npub fn run() -> Pair = Pair { x: 1, y: 2 }",
    optimizationLevel: "voyd",
  });
  if (!built.success) throw new Error(JSON.stringify(built.diagnostics));
  expect(await built.run({ entryName: "run" })).toEqual({ x: 1, y: 2 });
  expect(() =>
    createSelfHostedCompiler({
      compiler: module,
      runtime: readFileSync(join(seed, "runtime.wasm")),
    }),
  ).toThrow(/runtime object version/);
  expect(() =>
    createSelfHostedCompiler({
      compiler: readFileSync(join(seed, "compiler.wasm")),
      runtime: stage.normal,
    }),
  ).toThrow(/runtime object version/);
  expect(() =>
    createSelfHostedCompiler({ compiler: module, runtime: measured }),
  ).toThrow(/runtime instrumentation/);
  // A copied object might have no build.json. Reject a different linker
  // format both on SDK construction and in a direct call to the guest.
  const runtime = Buffer.from(stage.normal);
  const [table] = WebAssembly.Module.customSections(
    new WebAssembly.Module(runtime),
    "voyd.runtime",
  );
  const versionOffset = runtime.indexOf(Buffer.from(table!));
  expect(versionOffset).toBeGreaterThan(0);
  runtime[versionOffset] = 0;
  expect(() => createSelfHostedCompiler({ compiler: module, runtime })).toThrow(
    /runtime object version/,
  );
  await expect(
    compiler.run({
      wasm: module,
      entryName: "compile",
      args: [
        {
          entry: "/src/main.voyd",
          root: "/src",
          files: [],
          packages: [],
          include_tests: false,
          optimize: true,
        },
        runtime,
      ],
    }),
  ).rejects.toThrow(/runtime object version/);
  const path = join(dir, "runtime.wasm");
  writeFileSync(path, measured);
  try {
    await expect(loadSelfHostedCompiler(file)).rejects.toThrow(
      /runtime has changed/,
    );
    expect(() => run(bootstrap, "--from", file, "--out", other)).toThrow(
      /runtime has changed/,
    );
    expect(readFileSync(rebuilt).equals(bytes)).toBe(true);
  } finally {
    writeFileSync(path, stage.normal);
  }
});

async function runtimeStrings(
  compiler: WebAssembly.Module,
  normal: Uint8Array,
) {
  // Objects built before token relocations use the same executable code
  // and the full string table. Exercise both with a shared token above
  // the single-byte signed LEB limit, then call through the panic path.
  const fixed = concat([
    normal.subarray(0, 8),
    ...wasmSections(normal)
      .filter((s) => s.name !== "voyd.tokens")
      .map((s) => s.bytes),
  ]);
  const values = Array.from({ length: 72 }, (_, i) => "🍏" + i);
  const message = "Array index out of bounds";
  values.push(message);
  const source = `pub fn at(i: i32) -> String
  let a = ${JSON.stringify(values)}
  a.at(i)

pub fn check(s: String) -> bool
  s == "🍏68"

pub fn short(s: String) -> bool
  s == "?" or "é" == s or s == "a\\0b" or s == "🍏"

fn seen(~calls: i32, s: String) -> bool
  calls += 1
  s == "!"

pub fn choices(s: String, other: String) -> i32
  var calls = 0
  let hit = seen(~calls, s) or other == "zz" or "é" == s or s == "a\\0" or s == "no"
  if hit: calls else: -calls

pub fn offset(s: String) -> bool
  let fruit = s.slice(bytes: 1, len: 4).to_string()
  fruit == "🍏" or "🍊" == fruit`;
  for (const runtime of [fixed, normal]) {
    const sdk = createSelfHostedCompiler({ compiler, runtime });
    const build = await sdk.compile({ source, optimizationLevel: "voyd" });
    if (!build.success) throw new Error(JSON.stringify(build.diagnostics));
    expect(Buffer.from(build.wasm).includes("trailing bytes")).toBe(
      runtime === fixed,
    );
    const at = (i: number) => build.run({ entryName: "at", args: [i] });
    await expect(at(72)).resolves.toBe(message);
    await expect(at(73)).rejects.toThrow(message);
    await expect(
      build.run({ entryName: "check", args: [await at(68)] }),
    ).resolves.toBe(true);
    for (const text of ["?", "é", "a\0b", "🍏", "", "a\0x", "🍎", "🍏68"]) {
      await expect(
        build.run({ entryName: "short", args: [text] }),
      ).resolves.toBe(["?", "é", "a\0b", "🍏"].includes(text));
    }
    const bytes = Buffer.from(build.wasm);
    expect(bytes.includes("key.word2")).toBe(true);
    expect(bytes.includes("key.word4")).toBe(true);
    for (const s of ["!", "é", "a\0", "no", "", "a", "a\0b", "zz", "ø"]) {
      for (const other of ["zz", "no"]) {
        const hit = other === "zz" || ["!", "é", "a\0", "no"].includes(s);
        await expect(
          build.run({ entryName: "choices", args: [s, other] }),
        ).resolves.toBe(hit ? 1 : -1);
      }
    }
    for (const fruit of ["🍏", "🍊"]) {
      await expect(
        build.run({ entryName: "offset", args: ["-" + fruit + "+"] }),
      ).resolves.toBe(true);
    }
    await expect(
      build.run({ entryName: "offset", args: ["-🍎+"] }),
    ).resolves.toBe(false);
  }
}

// Only the host adapter constructs Lookup and its nested record. A public
// reader must handle both those layouts and a generic record from the SDK.
async function callbackRecords(stage: string) {
  const compiler = await loadSelfHostedCompiler(stage);
  const linked = await compiler.compile({
    source: `use pkg::web::all
pub type Lookup = { params: { id: i32 } }

pub fn key(input: Lookup) -> i32
  input.params.id

pub type RequestData = { params: { id: i32 }, query: { delta: i32 } }
pub obj Reply { pub id: i32, pub ok: bool }

pub fn accepted(id: i32) -> Reply
  Reply { id, ok: true }

pub fn respond(input: RequestData) -> Json<Reply>
  let id = input.params.id + input.query.delta
  if id < 0:
    return json(Reply { id, ok: false }, status: 400)
  if id == 0:
    json(Reply { id, ok: false }, status: 404)
  else:
    json(Reply { id, ok: true })

pub fn main(): HttpServer -> void
  serve(port: 3000) do:
    get("/item/:id") do(input: Lookup):
      json(key(input))
    get("/reply/:id") do(input: RequestData):
      respond(input)
    get("/accepted/:id") do(input: Lookup):
      accepted(input.params.id)`,
    optimizationLevel: "voyd",
    emitWasmText: true,
  });
  if (!linked.success) throw new Error(JSON.stringify(linked.diagnostics));
  const reader = linked.wasmText?.match(
    /\n \(func [^\n]*::key [\s\S]*?\n \)/,
  )?.[0];
  expect(reader?.match(/call \$record\.get\./g)).toHaveLength(2);
  const wasm = new WebAssembly.Instance(linked.module).exports;
  const scalar = wasm["$scalar.0"] as CallableFunction;
  const vector = wasm.$vec as CallableFunction;
  expect(scalar(vector(0), 42)).toEqual([42, 200]);
  // The first entry passes the entire input to key. The second can
  // forward native lanes through all three returns of respond.
  const native = linked.wasmText?.match(
    /\n \(func [^\n]*::respond [^\n]*\(result i32 i32 i32\)[\s\S]*?\n \)/,
  )?.[0];
  expect(native).toBeDefined();
  expect(native).not.toContain("struct.new");
  const reply = wasm["$scalar.1"] as CallableFunction;
  expect(reply(vector(0), 40, 2)).toEqual([42, 1, 200]);
  expect(reply(vector(0), 1, -1)).toEqual([0, 0, 404]);
  expect(reply(vector(0), 1, -2)).toEqual([-1, 0, 400]);
  // A helper with fewer parameters than result fields must supply the
  // computed field instead of projecting a nonexistent second argument.
  const accepted = wasm["$scalar.2"] as CallableFunction;
  expect(accepted(vector(0), 42)).toEqual([42, 1]);
  await expect(
    linked.run({
      entryName: "respond",
      args: [{ params: { id: 40 }, query: { delta: 2 } }],
    }),
  ).resolves.toEqual({ value: { id: 42, ok: true }, status: 200 });
  await expect(
    linked.run({ entryName: "key", args: [{ params: { id: 41 } }] }),
  ).resolves.toBe(41);
}

// Exercise the same verified artifact for edits, cold builds and overlapping
// requests. Parse counts come from inside the compiler, never elapsed time.
it("reuses checked bodies, invalidates lookups and links only proven local edits", async () => {
  const inputs = {
    compiler: stage.module,
    runtime: stage.normal,
    instrumentedRuntime: stage.measured,
  };
  const warm = createSelfHostedCompiler(inputs);
  const checker = createSelfHostedCompiler(inputs);
  const inspector = createSelfHostedCompiler(inputs);
  const clean = createSelfHostedCompiler({ ...inputs, compilerCache: "none" });
  type Options = Parameters<typeof warm.compile>[0];
  const compare = async (input: Options, success = true) => {
    const reference = await clean.compile(input);
    const actual = await warm.compile(input);
    expect(actual.success, JSON.stringify(actual.diagnostics)).toBe(success);
    expect(actual.success).toBe(reference.success);
    expect(actual.diagnostics).toEqual(reference.diagnostics);
    expect(actual.analysis).toEqual(reference.analysis);
    if (actual.success && reference.success)
      expect(Buffer.from(actual.wasm).equals(reference.wasm)).toBe(true);
    expect(await checker.check(input)).toEqual(reference.analysis);
    const inspected = await inspector.analyze(input);
    expect(inspected).toEqual(await clean.analyze(input));
    return { actual, inspected, stats: await warm.semanticCacheStats() };
  };

  // Novel values in several functions, including changed slots, runtime
  // helper calls and comparisons. A caller can mutate the returned bytes.
  const local = (left: number, right: number, reverse = false) => ({
    source: [
      "fn adjust(x: i32) -> i32 = x + " + left,
      "fn other(x: i32) -> i32 = x + " + right,
      "pub fn main() -> i32 = adjust(40) + other(1)",
      "pub fn compare(a: String, b: String) -> bool",
      "  let x = a.to_bytes()",
      "  let y = b.to_bytes()",
      reverse ? "  y.len() > x.len()" : "  x.len() < y.len()",
    ].join("\n"),
    optimizationLevel: "voyd" as const,
  });
  const first = await compare(local(1, 2));
  expect(first.stats?.reusedSignatures).toBe(0);
  if (first.actual.success) first.actual.wasm.fill(0);
  for (const n of [2, 3, 4, 5]) {
    const { actual, stats } = await compare(local(n, n + 2, n % 2 === 0));
    expect(stats).toMatchObject({
      reusedSignatures: 4,
      checkedBodies: 3,
      reusedBodies: 1,
      emitted: 3,
      reusedEmission: 1,
    });
    if (actual.success) {
      expect(await actual.run({ entryName: "main" })).toBe(43 + 2 * n);
      actual.wasm.fill(0);
    }
  }
  // Only the most recent image survives.
  const same = await compare(local(5, 7));
  expect(same.stats).toMatchObject({
    checkedBodies: 0,
    reusedBodies: 4,
    emitted: 0,
    reusedEmission: 4,
  });
  expect(await checker.semanticCacheStats()).toMatchObject({
    emitted: 0,
    reusedEmission: 0,
  });
  expect(await clean.semanticCacheStats()).toBeUndefined();
  // The comparison uses byte views, so it cannot use primitive replay.
  // Its header is fixed even when the last instruction or its span moves.
  const original = local(5, 7);
  for (const tail of [
    "x.len() <   y.len()",
    "// compare 🪴\r\n  y.len() > x.len()",
    "x.len() < y.len()",
  ]) {
    const { stats } = await compare({
      ...original,
      source: original.source.replace("x.len() < y.len()", tail),
    });
    expect(stats).toMatchObject({
      checkedBodies: 1,
      reusedBodies: 3,
      emitted: 1,
      reusedEmission: 3,
    });
  }
  // Checks advance semantic state without emitting. Edit the later
  // function first, then both functions and then the earlier one again.
  // Relocation must start from the bodies in the original image.
  for (const input of [local(5, 6), local(4, 8), local(3, 8)]) {
    expect(await warm.check(input)).toEqual(await clean.check(input));
    expect(await warm.semanticCacheStats()).toMatchObject({
      emitted: 0,
      reusedEmission: 0,
    });
  }
  expect((await compare(local(3, 8))).stats).toMatchObject({
    checkedBodies: 0,
    emitted: 2,
    reusedEmission: 2,
  });
  await warm.check(local(3, 8));
  expect((await compare(local(3, 8))).stats?.reusedEmission).toBe(4);
  await warm.check(local(2, 8));
  expect((await compare(local(1, 7, true))).stats).toMatchObject({
    emitted: 3,
    reusedEmission: 1,
  });
  // Cross a signed LEB boundary in both directions, including a pending
  // check. Byte equality includes the shifted source map of the caller.
  const width = (n: number) => ({
    source:
      "fn one(n: i32) -> i32 = n + " + n + "\npub fn main() -> i32 = one(1)",
  });
  await compare(width(63));
  expect((await compare(width(64))).stats).toMatchObject({
    checkedBodies: 1,
    emitted: 1,
    reusedEmission: 1,
  });
  await warm.check(width(63));
  expect((await compare(width(63))).stats?.reusedEmission).toBe(1);
  await warm.check(width(62));
  await warm.check({ source: "pub fn main() -> i32 = missing" });
  expect((await compare(width(62))).stats?.reusedEmission).toBe(0);
  // Source offsets match, but line numbers change. Replace only the map.
  const oneLine = await compare({ source: "//x\n" + width(64).source });
  const twoLines = await compare({ source: "//\n\n" + width(64).source });
  expect(twoLines.stats).toMatchObject({ emitted: 0, reusedEmission: 2 });
  if (!oneLine.actual.success || !twoLines.actual.success)
    throw new Error("Expected mapped functions");
  expect(Buffer.from(oneLine.actual.wasm).equals(twoLines.actual.wasm)).toBe(
    false,
  );

  // Shift a following function, its panic site and the repeated
  // signatures of a re-export. Alternate code and source widths so
  // the next edit uses the index from the most recent successful link.
  const shiftedSource = (n: number) => ({
    entryPath: "main.voyd",
    files: {
      "main.voyd": `pub use src::lib::adjust as first
pub use src::lib::adjust as second
pub use src::lib::later
pub fn main(x: i32) -> i32 = first(x) + later(x)`,
      "lib.voyd": `// 🍋
pub fn adjust(x: i32) -> i32 = x + ${n}
pub fn later(x: i32) -> i32 = adjust(x) + 1`,
    },
    optimizationLevel: "voyd" as const,
  });
  await compare(shiftedSource(9));
  for (const n of [100, 99, 9]) {
    const { stats } = await compare(shiftedSource(n));
    expect(stats).toMatchObject({
      checkedBodies: 2,
      emitted: 2,
      reusedEmission: 1,
    });
  }
  await warm.check(shiftedSource(999));
  expect((await compare(shiftedSource(1000))).stats?.reusedEmission).toBe(1);
  // Removing a checked addition changes the number of panic sites.
  expect((await compare(shiftedSource(0))).stats?.reusedEmission).toBe(0);

  // Rebuild just the independent expression, including its scratch locals
  // and any new or removed source marks. Keep the caller and its neighbour.
  const calculation = (body: string, crlf = false) => ({
    entryPath: "main.voyd",
    files: {
      "main.voyd": `use src::lib::calc
pub fn main(x: i32, y: i32) -> i32 = calc(x, y)
pub fn later(x: i32) -> i32 = 42 / x`,
      "lib.voyd":
        (crlf ? "// 🍋\r\n" : "// 🍋\n\n") +
        `pub fn calc(x: i32, y: i32) -> i32 = ${body}`,
    },
    optimizationLevel: "voyd" as const,
  });
  const oneBody = {
    checkedBodies: 1,
    reusedBodies: 2,
    emitted: 1,
    reusedEmission: 2,
  };
  await compare(calculation("x + 2"));
  for (const body of ["2 + x", "if x > y: x else: y + 2"]) {
    expect((await compare(calculation(body))).stats).toMatchObject(oneBody);
  }
  // The panic site disappeared. Reuse checked bodies but rebuild metadata.
  expect((await compare(calculation("x"))).stats).toMatchObject({
    checkedBodies: 1,
    reusedEmission: 0,
  });
  for (const body of [
    "if x > y: x else: y",
    "if x < 3: y else: if x > 9: x else: y",
    "x",
  ]) {
    expect((await compare(calculation(body))).stats).toMatchObject(oneBody);
  }
  await compare(calculation("x + 1"));
  expect((await compare(calculation("1 + x", true))).stats).toMatchObject(
    oneBody,
  );
  expect((await compare(calculation("1 + x"))).stats).toMatchObject({
    emitted: 0,
    reusedEmission: 3,
  });

  // Move a call inside an otherwise equal-size function, then grow the
  // body across a length-prefix boundary while shrinking its neighbour.
  const resize = (a: number, b: number, c: number) => ({
    source: [
      `fn one(n: i32) -> i32 = n + ${a} + ${b} + 1 + 1 + 1`,
      `fn two(n: i32) -> i32 = n + ${c}`,
      "//x",
      "pub fn main() -> i32 = one(1) + two(2)",
    ].join("\n"),
    optimizationLevel: "voyd" as const,
  });
  await compare(resize(63, 64, 64));
  expect((await compare(resize(64, 63, 64))).stats?.reusedEmission).toBe(2);
  await warm.check(resize(64, 63, 63));
  expect((await compare(resize(64, 64, 63))).stats).toMatchObject({
    emitted: 2,
    reusedEmission: 1,
  });
  expect((await compare(resize(63, 64, 64))).stats?.reusedEmission).toBe(1);
  // Only the caller's original line moved. Next, change a callee's
  // encoded width while moving the caller back to its previous line.
  const movedLine = resize(63, 64, 64);
  movedLine.source = movedLine.source.replace("//x", "//\n");
  expect((await compare(movedLine)).stats).toMatchObject({
    emitted: 0,
    reusedEmission: 3,
  });
  expect((await compare(resize(64, 63, 64))).stats?.reusedEmission).toBe(2);
  await compare({ ...local(5, 7), instrument: true });
  await compare({ ...local(5, 8), instrument: true });
  await compare({ ...local(5, 8), optimizationLevel: "none" });
  const inspectedEdit = { ...local(6, 8), optimizationLevel: "none" as const };
  expect(await warm.analyze(inspectedEdit)).toEqual(
    await clean.analyze(inspectedEdit),
  );
  expect((await compare(inspectedEdit)).stats).toMatchObject({
    checkedBodies: 0,
    emitted: 1,
    reusedEmission: 3,
  });

  // Removing unused functions renumbers the live targets. The optimized
  // caller also contains a literal where the checked queue has a call.
  const direct = (
    n: number,
    delta = 2,
    { callee = "incr", folded = 20 } = {},
  ) => ({
    source: `fn unused(x: i32) -> i32 = x * 10
fn folded() -> i32 = ${folded}
fn incr(x: i32) -> i32 = x + 1
fn decr(x: i32) -> i32 = x - 1
fn walk(n: i32, x: i32) -> i32
  if n <= 0: x + folded() else: walk(n - 1, x + ${delta})
pub fn main(x: i32) -> i32 = walk(2, ${callee}(x + ${n})) + folded()`,
    optimizationLevel: "voyd" as const,
  });
  await compare(direct(63));
  expect((await compare(direct(64))).stats).toMatchObject({
    checkedBodies: 1,
    emitted: 1,
    reusedEmission: 2,
  });
  await warm.check(direct(63));
  await warm.check(direct(62, 3));
  const recursive = await compare(direct(62, 3));
  expect(recursive.stats).toMatchObject({
    checkedBodies: 0,
    emitted: 2,
    reusedEmission: 1,
  });
  if (!recursive.actual.success) throw new Error("Expected a recursive call");
  await expect(
    recursive.actual.run({ entryName: "main", args: [5] }),
  ).resolves.toBe(114);
  // Both direct users embed the changed literal. One is also edited.
  const projected = await compare(direct(61, 3, { folded: 21 }));
  expect(projected.stats).toMatchObject({
    checkedBodies: 2,
    emitted: 2,
    reusedEmission: 1,
  });
  if (!projected.actual.success) throw new Error("Expected a folded call");
  await expect(
    projected.actual.run({ entryName: "main", args: [5] }),
  ).resolves.toBe(115);
  // A new callee changes reachability even at the same source width.
  const retargeted = await compare(
    direct(61, 3, { callee: "decr", folded: 21 }),
  );
  expect(retargeted.stats?.reusedEmission).toBe(0);

  // A check leaves a packed program and no linked image. Inspect it
  // twice, change just the editable function, then force a complete
  // emission. Preserve effect metadata, field order, literal bits and
  // the first argument count that needs more than one byte. Widen the
  // array beyond the 13-bit span length in both cached bodies.
  const reportValues = ["9223372036854775808u64", ...Array(255).fill("1u64")];
  const report = (n: number) => ({
    source: `pub trait Clock
  fn now(self) -> i32
obj Report { values: Array<u64>, scale: f64, time: i32 }
pub fn stamp(n: i32) -> i32 = n + ${n}
pub fn report(): Clock -> Report
  Report { time: stamp(Clock::now()), values: [${" ".repeat(8192)}${reportValues.join(", ")}], scale: -0.5 }`,
    optimizationLevel: "none" as const,
    instrument: true,
  });
  await warm.check(report(1));
  for (const n of [1, 1, 2]) {
    expect(await warm.analyze(report(n))).toEqual(
      await clean.analyze(report(n)),
    );
    expect((await warm.semanticCacheStats())?.checkedBodies).toBe(n - 1);
  }
  expect((await compare(report(2))).stats).toMatchObject({
    checkedBodies: 0,
    emitted: 2,
    reusedEmission: 0,
  });

  // A literal read can be folded into every caller. Editing its
  // initializer must replace the earlier embedded values as well.
  for (const n of [40, 41]) {
    const { actual } = await compare({
      source: `let base = ${n}
fn add(x: i32) -> i32 = x + base
pub fn main() -> i32 = add(1) + base`,
      optimizationLevel: "voyd",
    });
    if (!actual.success)
      throw new Error("Expected a valid literal initializer");
    expect(actual.artifact.sites.some((s) => s.op === "constant")).toBe(false);
    expect(await actual.run({ entryName: "main" })).toBe(n * 2 + 1);
  }

  // Turning a dynamic element into a literal reserves a slot before
  // the unedited array and string. Their embedded indices must follow.
  for (const item of ["n", "1", "n"]) {
    const { actual } = await compare({
      source: `fn first(n: i32) -> Array<i32> = [${item}, 2]
fn later() -> Array<String> = ["a", "🍐"]
pub fn main() -> i32 = first(3).at(0) + later().at(1).byte_len()`,
      optimizationLevel: "voyd",
    });
    if (!actual.success) throw new Error("Expected valid array literals");
    expect(await actual.run({ entryName: "main" })).toBe(item === "n" ? 7 : 5);
  }

  // The last spread wins, but only an explicit field can duplicate a
  // label. Move the selected field between the two ends of the layout.
  const fields = Array.from({ length: 32 }, (_, i) => `k${i}`);
  const record = (names: string[], duplicate = false) => ({
    source: `obj Row { ${names.map((k) => k + ": i32").join(", ")} }
pub fn main() -> i32
  let row = Row { ${fields.map((k, i) => k + ": " + i).join(", ")} }
  let result = Row { k0: 1, ...row, ${duplicate ? "k0" : "k31"}: 42 }
  result.k0 + result.k31`,
  });
  for (const names of [fields, fields.toReversed()]) {
    const { actual } = await compare(record(names));
    if (!actual.success) throw new Error("Expected a valid record spread");
    expect(await actual.run({ entryName: "main" })).toBe(42);
  }
  await compare(record(fields, true), false);

  // Check both argument mapping directions. Evaluate writes left to
  // right, then bind the final default to the declared parameter names.
  const args = fields
    .toReversed()
    .map((k) => k + ": step(~n)")
    .join(", ");
  for (const supplied of [args, `{ ${args} }`]) {
    const { actual } = await compare({
      source: `fn step(~n: i32) -> i32
  n += 1
  n
fn pick(a: i32, { ${fields.map((k) => k + ": i32").join(", ")}, end: i32 = k31 + a }) -> i32
  end * 100 + k0
pub fn main() -> i32
  var n = 0
  pick(2, ${supplied})`,
    });
    if (!actual.success) throw new Error("Expected a reordered call");
    expect(await actual.run({ entryName: "main" })).toBe(332);
  }

  // Refine two names in reverse declaration order and fill the page.
  // A write on an exiting arm must leave the other path intact.
  const scoped = (exit: boolean) => ({
    source: [
      "obj A { priv a: i32 }",
      "obj B { priv b: i32 }",
      "type U = A | B",
      "fn replace(~item: U) -> void",
      "  item = B { b: 4 }",
      "fn read(flag: bool) -> i32",
      "  var item: U = A { a: 37 }",
      "  let other: U = B { b: 4 }",
      "  if other is B and item is A:",
      ...Array.from({ length: 130 }, (_, i) => `    let v${i} = ${i + 1}`),
      "    if flag:",
      "      replace(~item)",
      exit ? "      return 9" : "      let x = 9",
      "    return item.a + other.b + v0",
      "  0",
      "pub fn main() -> i32 = read(true) + read(false)",
    ].join("\n"),
  });
  await compare(scoped(true));
  await compare(scoped(false), false);
  {
    const { actual } = await compare(scoped(true));
    if (!actual.success) throw new Error("Expected a restored refinement");
    expect(await actual.run({ entryName: "main" })).toBe(51);
  }

  // Inferred results, generated targets and the first unvisited body
  // on failure must be the same as a new queue, including shifted spans.
  const inferred = (body: string) => ({
    source: [
      "fn convert(x: i32) = " + body.padEnd(6),
      "fn unedited(x: i32) -> i32 = x + 1",
      "fn id<T>(x: T) -> T = x",
      "pub fn main() -> i32 = id(convert(42))",
      "fn later(n: i32) -> i32 = 42 / n",
    ].join("\n"),
  });
  await compare(inferred("x"));
  expect((await compare(inferred("x + 1"))).stats).toMatchObject({
    reusedSignatures: 4,
    reusedBodies: 2,
  });
  await compare(inferred("true"), false);
  expect((await compare(inferred("x"))).stats?.reusedSignatures).toBe(0);
  await compare(inferred("absent"), false);
  await compare({ source: "// 🍎\r\n" + inferred("absent").source }, false);
  await compare(inferred("("), false);
  await compare(inferred("x"));

  // Check a later inferred result and enqueue a specialization while
  // the overload probe and the cached revision share earlier pages.
  for (const n of [1, 2]) {
    const { actual, stats } = await compare({
      source: [
        "pub fn main() -> i32 = choose(id(late())) + v0(v31(v32(v63(0))))",
        "fn choose(x: f64) -> i32 = 0",
        "fn choose(x: i32) -> i32 = x",
        "fn id<T>(x: T) -> T = x",
        ...Array.from(
          { length: 64 },
          (_, i) => `fn v${i}(x: i32) -> i32 = x + 1`,
        ),
        `fn late() = ${n}`,
      ].join("\n"),
    });
    if (!actual.success) throw new Error("Expected a valid specialization");
    expect(await actual.run({ entryName: "main" })).toBe(n + 4);
    if (n === 2) expect(stats?.reusedBodies).toBeGreaterThanOrEqual(64);
  }

  // Include rejected candidates and invalidate negative lookups when
  // the import, overload group or set of implementations changes.
  const overloaded = (body: string) => ({
    source: [
      "fn choose(x: bool) -> i32 = " + body.padEnd(10),
      "fn choose(x: i32) -> i32 = x",
      "fn stable() -> i32 = 1",
      "pub fn main() -> i32 = choose(1)",
    ].join("\n"),
  });
  await compare(overloaded("1"));
  expect((await compare(overloaded("2 + 3"))).stats).toMatchObject({
    reusedSignatures: 4,
    invalidatedBodies: 2,
    reusedBodies: 2,
  });
  const missing = overloaded("1").source.replace(
    "fn choose(x: i32) -> i32 = x",
    "",
  );
  await compare({ source: missing }, false);
  await compare(overloaded("1"));
  const source = "use src::values::answer\npub fn main() -> i32 = answer()";
  for (const file of [
    undefined,
    "pub fn other() -> i32 = 1",
    "pub fn answer() -> i32 = 2",
    undefined,
    "pub fn answer() -> i32 = 3",
  ]) {
    await compare(
      { source, files: file ? { values: file } : {} },
      !!file?.includes("answer"),
    );
  }
  // The first match consults the imports for Local<bool>. The second
  // resolves a separate specialization only while checking its body.
  const families = `pub union Shape<T>
  Small
  Big { n: T }
pub type Alias<T> = Shape<T>
pub union Other<T>
  Small
  Big { n: T }`;
  for (const imported of ["Alias", "Other", "Shape", "Alias"]) {
    const use = `use src::lib::${imported} as Local
pub fn first(x: Local<bool>) -> i32
  match x
    Small: 1
    Big: 2
pub fn main() -> i32
  let s: src::lib::Alias<i32> = src::lib::Alias<i32>::Big { n: 42 }
  match s
    Small: 0
    Big { n }: n`;
    const { actual } = await compare(
      { source: use, files: { lib: families } },
      imported !== "Other",
    );
    if (actual.success)
      expect(await actual.run({ entryName: "main" })).toBe(42);
    else expect(actual.diagnostics[0]?.message).toContain("No visible variant");
  }
  // The same filenames can arrive through different grants. A valid
  // closed lookup cannot make a deleted disk file visible or vice versa.
  const folder = mkdtempSync(join(dir, "session-"));
  const disk = { source, roots: { src: folder } };
  const file = join(folder, "values.voyd");
  writeFileSync(file, "pub fn answer() -> i32 = 2");
  await compare(disk);
  rmSync(file);
  await compare(disk, false);
  writeFileSync(file, "pub fn answer() -> i32 = 3");
  await compare(disk);
  const stable = "fn direct(n: i32) -> i32 = n + 2\n";
  await compare({ source: stable + "pub fn main() -> i32 = direct(1)" });
  const shifted = await compare({
    source: stable + "fn more() -> i32 = 4\npub fn main() -> i32 = direct(2)",
  });
  expect(shifted.stats).toMatchObject({ reusedSignatures: 0, reusedBodies: 1 });

  const trait = (impl: string) => ({
    source: [
      "trait Read",
      "  fn data(self) -> i32",
      "obj Data {}",
      impl,
      "fn read(item: Read) -> i32 = item.data()",
      "pub fn main() -> i32 = read(Data {})",
    ].join("\n"),
  });
  await compare(trait(""), false);
  await compare(trait("impl Read for Data\n  fn data(self) -> i32 = 42"));
  await compare(trait(""), false);

  const cycle = (value: string, pure = false) => ({
    source: [
      "pub trait Clock",
      "  fn now(self) -> i32",
      "fn first(n: i32) -> i32",
      "  if n > 0:",
      "    return again(n - 1)",
      "  " + value.padEnd(12),
      "fn again(n: i32) -> i32 = first(n)",
      "pub fn main(): " + (pure ? "()" : "Clock") + " -> i32 = again(0)",
    ].join("\n"),
  });
  for (const value of ["42", "Clock::now()", "43"]) {
    const { inspected } = await compare(cycle(value));
    const effects = inspected.view?.functions.find((f) =>
      f.name.endsWith("::main"),
    )?.effects;
    expect(effects).toEqual(
      value.includes("Clock") ? ["src::main::Clock"] : [],
    );
  }
  await compare(cycle("42", true));
  await compare(cycle("Clock::now()", true), false);

  // The first write in the outer arm is in the nested else. Changing it
  // must update the indirect call even though the other arm clears it.
  for (const job of ["tick", "ring", "idle", "tick"]) {
    const callback = `trait Tick
  fn now(self) -> i32
trait Alarm
  fn ring(self) -> i32
fn tick() = Tick::now()
fn ring() = Alarm::ring()
fn idle(): () -> i32 = 3
obj State { work: fn(): (open) -> i32 }
pub fn main(): () -> i32
  var s = State { work: idle }
  if true:
    if false:
      void
    else:
      s.work = ${job}
  else:
    s.work = idle
  try open
    s.work()
  Tick::now(tail):
    tail(42)`;
    const { actual } = await compare({ source: callback }, job !== "ring");
    if (actual.success)
      expect(await actual.run({ entryName: "main" })).toBe(
        job === "idle" ? 3 : 42,
      );
    else expect(actual.diagnostics[0]?.message).toContain("Alarm");
  }

  // A pure concrete prefix still has to admit a new effect in a template
  // probe. A previous cycle check is valid only for the same checked bodies.
  const probes = (body: string, generic: string) => ({
    source: [
      "trait Read",
      "  fn data(self) -> i32",
      "let seed: i32 = first()",
      "let answer: i32 = seed + 1",
      "fn first() -> i32 = " + body,
      "fn read<T>(x: T): Read -> i32 = Read::data()",
      "fn again<T>(x: T): Read -> i32 = Read::data() + answer",
      "fn unused<T>(x: T): () -> i32 = " + generic,
      "pub fn main() -> i32 = answer",
    ].join("\n"),
  });
  await compare(probes("40", "answer"));
  await compare(probes("answer", "answer"), false);
  await compare(probes("40", "Read::data()"), false);
  await compare(probes("41", "answer"));

  // Cross the receiver index threshold, with the matching method at
  // either end. An alias still overlaps its concrete implementation.
  const readings = (size: number, conflict = false) => ({
    source: [
      "trait Reading",
      "  fn score(self) -> i32",
      "  fn adjusted(self) -> i32 = self.score() + 1",
      ...Array.from({ length: size }, (_, i) =>
        [
          `obj Row${i} {}`,
          `impl Reading for Row${i}`,
          `  fn score(self) -> i32 = ${i}`,
        ].join("\n"),
      ),
      ...(conflict
        ? [
            "type Same = Row0",
            "impl Reading for Same",
            "  fn score(self) -> i32 = 0",
          ]
        : []),
      "fn take(row: Reading) -> i32 = row.score()",
      `pub fn main() -> i32 = take(Row0 {}) + Row${size - 1} {}.adjusted()`,
    ].join("\n"),
  });
  for (const size of [22, 24, 27]) {
    const { actual } = await compare(readings(size));
    if (actual.success)
      expect(await actual.run({ entryName: "main" })).toBe(size);
  }
  const overlap = await compare(readings(27, true), false);
  expect(overlap.actual.diagnostics[0]?.message).toMatch(
    /Overlapping implementations/,
  );
  await compare(readings(27));

  // Keep one table per site across edits to the set of receivers.
  // Two calls share an i32 specialization. The middle calls must use
  // the String specialization and the other requirement respectively.
  for (const receiver of ["First", "Second", "First"]) {
    const { actual, inspected } = await compare({
      source: `trait Project
  fn echo<T>(self, x: T) -> T
  fn mark(self) -> i32
obj First {}
obj Second {}
impl Project for First
  fn echo<U>(self, x: U) -> U = x
  fn mark(self) -> i32 = 3
impl Project for Second
  fn echo<V>(self, x: V) -> V = x
  fn mark(self) -> i32 = 5
fn apply(p: Project, n: i32) -> i32
  p.echo(n) + p.echo("ok").byte_len() + p.mark() + p.echo(1)
pub fn main() -> i32 = apply(First {}, 9) + apply(${receiver} {}, 19)`,
      optimizationLevel: "voyd",
    });
    const tables = inspected.view!.tables;
    expect(tables).toHaveLength(4);
    expect(tables[0].witnesses).toHaveLength(receiver === "First" ? 1 : 2);
    expect(tables[0]).toEqual(tables[3]);
    expect(tables[0].targets).not.toEqual(tables[1].targets);
    expect(tables[0].targets).not.toEqual(tables[2].targets);
    if (actual.success)
      expect(await actual.run({ entryName: "main" })).toBe(
        receiver === "First" ? 40 : 42,
      );
  }

  // The most recent request owns the instance and index even across
  // mixed entry points. A compatible check can leave pending edits.
  await compare(local(0, 1));
  await warm.check(local(2, 3, true));
  await compare(local(3, 3, true));
  const [check, view, build] = await Promise.all([
    warm.check(inferred("invalid")),
    warm.analyze(cycle("42")),
    warm.compile(local(7, 8)),
  ]);
  expect(check).toEqual(await clean.check(inferred("invalid")));
  expect(view).toEqual(await clean.analyze(cycle("42")));
  if (!build.success) throw Error(JSON.stringify(build.diagnostics));
  expect(await build.run({ entryName: "main" })).toBe(56);
  await compare(local(7, 9));
});

async function incrementalBuilds(stage: string) {
  const warm = await loadSelfHostedCompiler(stage);
  const cold = await loadSelfHostedCompiler(stage, { compilerCache: "none" });
  const source = "use src::util::answer\npub fn main() -> i32 = answer()";
  const header = "//! 😀\r\nfn café() -> i32 = 40\r\n/// Add two\r\n";
  const util = (n: number) => header + "pub fn answer() -> i32 = café() + " + n;
  const options = (n: number) => ({ source, files: { util: util(n) } });
  const compare = async (input: Parameters<typeof warm.compile>[0]) => {
    const a = await warm.compile(input);
    // A package search path forces ordinary lazy discovery, even when
    // every reachable source happens to be in the virtual tree.
    const b = await cold.compile({ ...input, pkgDirs: ["./unused-packages"] });
    expect(a.diagnostics).toEqual(b.diagnostics);
    expect(a.analysis.sources).toEqual(b.analysis.sources);
    expect(a.analysis.modules).toEqual(b.analysis.modules);
    expect(a.success).toBe(b.success);
    if (a.success && b.success)
      expect(Buffer.from(a.wasm).equals(b.wasm)).toBe(true);
    return a;
  };

  const first = await compare(options(1));
  if (!first.success) throw new Error(JSON.stringify(first.diagnostics));
  const count = Object.keys(first.analysis.modules).length;
  expect(await cold.parseCacheStats()).toBeUndefined();
  expect(await warm.parseCacheStats()).toMatchObject({
    parsed: count,
    reused: 0,
  });
  Object.assign(first.module, { userProperty: 42 });
  first.wasm.fill(0);
  const unchanged = await compare(options(1));
  if (!unchanged.success)
    throw new Error(JSON.stringify(unchanged.diagnostics));
  expect(unchanged.module).not.toBe(first.module);
  expect(unchanged.module).not.toHaveProperty("userProperty");
  expect(await unchanged.run({ entryName: "main" })).toBe(41);
  for (const [path, module] of Object.entries(first.analysis.modules)) {
    expect(unchanged.analysis.modules[path]).toBe(module);
    expect(Object.isFrozen(module.declarations)).toBe(true);
  }
  const inspection = await warm.analyze(options(1));
  expect(inspection.modules).toEqual(first.analysis.modules);
  expect(await warm.parseCacheStats()).toMatchObject({
    parsed: 0,
    reused: count,
  });
  await warm.document(options(2));
  expect(await warm.parseCacheStats()).toEqual({
    parsed: 1,
    reused: count - 1,
    reusedDeclarations: 1,
  });
  const changed = await compare({ ...options(2), instrument: true });
  if (!changed.success) throw new Error(JSON.stringify(changed.diagnostics));
  expect(await warm.parseCacheStats()).toMatchObject({
    parsed: 0,
    reused: count,
  });
  expect(changed.artifact.instrument).toBe(true);
  expect(await changed.run({ entryName: "main" })).toBe(42);
  expect(await first.run({ entryName: "main" })).toBe(41);
  // An edit can change just the documentation without changing code.
  const docs = await compare({
    source,
    files: { util: util(2).replace("Add two", "New documentation") },
  });
  expect(
    Object.values(docs.analysis.modules).some((m) =>
      m.declarations.some((d) => d.doc === "New documentation"),
    ),
  ).toBe(true);
  await compare(options(2));
  expect(
    (await compare({ source, files: { util: util(2) + " +" } })).success,
  ).toBe(false);
  await compare(options(2));
  expect(await warm.parseCacheStats()).toMatchObject({
    parsed: 0,
    reused: count,
  });

  // New references, ambiguous facades, removal and eviction all need
  // fresh path probes even when the entry text has not changed.
  const indirect = header + "pub fn answer() -> i32 = src::value::read()";
  expect(
    (
      await compare({
        source,
        files: {
          util: indirect,
          value: "pub fn read() -> i32 = 5",
        },
      })
    ).success,
  ).toBe(true);
  expect((await compare({ source, files: { util: indirect } })).success).toBe(
    false,
  );
  expect(
    (
      await compare({
        source,
        files: {
          util: util(3),
          "util/pkg.voyd": util(3),
        },
      })
    ).success,
  ).toBe(false);
  expect((await compare({ source, files: {} })).success).toBe(false);
  // With a qualified expression there is no import site to use for the
  // ambiguity. The ordinary file wins even when its facade arrived first.
  const ambiguous = await compare({
    source: "pub fn main() -> i32 = src::util::answer()",
    files: { "util/pkg": util(3), util: util(4) },
  });
  expect(ambiguous.diagnostics[0]?.span.file).toMatch(/\/util\.voyd$/);
  await compare({ source: "pub fn main() -> i32 = 0" });
  await compare(options(2));
  expect(await warm.parseCacheStats()).toMatchObject({ parsed: 2 });
  const builds = await Promise.all([
    warm.compile(options(6)),
    warm.compile(options(7)),
  ]);
  for (const [i, result] of builds.entries()) {
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    expect(await result.run({ entryName: "main" })).toBe(46 + i);
  }
  await compare(options(7));

  // Restart in the middle of a file after multi-declaration groups. Keep
  // all UTF-16 spans, doc comments and error precedence identical.
  const file = "edit.voyd";
  const original = "\ufeff#!no_prelude\r\nuse src::m::{ x, y }\r\n" + util(2);
  for (const text of [
    original,
    original.replace("+ 2", "+ 33"),
    original + ' "',
    original.replace("Add two", "🍎"),
    original.replace("pub fn", "pubx fn"),
    original.replace("pub fn", "  pub fn"),
    original.replace("40", "40\r\n// more"),
    original.replace("café() + 2", '"hello ${x}"'),
    original,
  ]) {
    const input = { file, source: text };
    expect(await warm.parse(input)).toEqual(await cold.parse(input));
  }
  await compare(options(7));
  expect(await warm.parseCacheStats()).toMatchObject({
    parsed: 0,
    reused: count,
  });

  // The middle declaration changes byte width without moving the UTF-16
  // spans. A changed doc comment invalidates its own declaration. Moving
  // the suffix by even one UTF-16 unit requires fresh source positions.
  const middle = (literal: string, doc: string) =>
    [
      "/// é🍏",
      "fn first() -> i32 = 42",
      `fn text() -> String = "${literal}"`,
      "/// " + doc,
      "pub fn next() -> i32 = first()",
      "pub fn main() -> i32 = next()",
    ].join("\r\n");
  const before = await compare({ source: middle("a", "before") });
  const main = Object.keys(before.analysis.modules).find((path) =>
    path.endsWith("/main.voyd"),
  )!;
  let previous = before.analysis.modules[main]!.declarations;
  for (const [literal, doc, reusedDeclarations] of [
    ["é", "before", 3],
    // Shared UTF-8 prefixes inside a scalar must not become restarts.
    ["ë", "before", 3],
    ["中", "before", 3],
    ["a", "change", 2],
    ["🍎", "change", 1],
    // A shifted suffix is no longer reusable from the original buffer.
    ["🍏", "change", 1],
    ["πx", "change", 1],
  ] as const) {
    const result = await compare({
      source: middle(literal, doc),
      // Exercise index edits across both closed and host-backed builds.
      ...(reusedDeclarations === 2 ? { pkgDirs: ["./unused-packages"] } : {}),
    });
    expect(result.success).toBe(true);
    const current = result.analysis.modules[main]!.declarations;
    expect(Object.isFrozen(current)).toBe(true);
    expect(current[0]).toBe(previous[0]);
    expect(current[1]).not.toBe(previous[1]);
    expect(current[2] === previous[2]).toBe(reusedDeclarations === 3);
    expect(current[3] === previous[3]).toBe(reusedDeclarations > 1);
    previous = current;
    expect(await warm.parseCacheStats()).toMatchObject({
      parsed: 1,
      reusedDeclarations,
    });
  }

  // One head can introduce several declarations. Reuse its suffix
  // again after the number of preceding declarations has changed.
  for (const names of ["x, y", "x   ", "x, z", "y   ", "x, y"]) {
    const input = {
      file: "group.voyd",
      source: original.replace("x, y", names),
    };
    expect(await warm.parse(input)).toEqual(await cold.parse(input));
  }

  // The lexer can stop before the end of this common suffix. Keep the
  // dependency list aligned when the middle loses or gains references.
  const paths = (body: string) => ({
    source: [
      "fn first() -> i32 = src::a::value()",
      "fn edit() -> i32 = " + body.padEnd(20),
      "fn last() -> i32 = src::c::value()",
      "fn sum() -> i32 = first() + edit() + last()",
      "pub fn main() -> i32 = sum()",
    ].join("\n"),
    files: {
      a: "pub fn value() -> i32 = 1",
      b: "pub fn value() -> i32 = 2",
      c: "pub fn value() -> i32 = 3",
    },
  });
  for (const body of ["src::b::value()", "0", "1 - 1", "src::b::value()"]) {
    const result = await compare(paths(body));
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    await expect(result.run({ entryName: "main" })).resolves.toBe(
      body === "src::b::value()" ? 6 : 4,
    );
  }
  expect(await warm.parseCacheStats()).toMatchObject({ reusedDeclarations: 4 });
  // An unfinished group, interpolation, or markup can swallow the old
  // boundary. Diagnostics must come from the complete updated file.
  for (const body of ["0", "(", '"${', "<article>", "0\n", "0"]) {
    const input = { file, source: paths(body).source };
    expect(await warm.parse(input)).toEqual(await cold.parse(input));
  }

  // Only an exact hit may reuse a compiled release module. Caller
  // mutations and WAT requests must leave the private bytes intact.
  const release = { ...options(2), optimizationLevel: "release" as const };
  for (let i = 0; i < 3; i++) {
    const result = await compare(release);
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    expect(await result.run({ entryName: "main" })).toBe(42);
    result.wasm.fill(0);
  }
  const wat = await compare({ ...release, emitWasmText: true });
  expect(wat.success && wat.wasmText).toContain("::main ");
  const raw = await compare({ ...release, optimizationLevel: "voyd" });
  if (!raw.success) throw new Error(JSON.stringify(raw.diagnostics));
  expect(await raw.run({ entryName: "main" })).toBe(42);
  // An unchanged raw request must neither expose the release cache key
  // nor make that key writable by the next in-place edit.
  raw.wasm.fill(0);
  // Checks can queue several changes without touching those bytes. The
  // next build can choose yet another revision, or undo the last check.
  await warm.check({ ...options(1), optimizationLevel: "voyd" });
  await warm.check({ ...options(4), optimizationLevel: "voyd" });
  const patched = await compare({ ...options(3), optimizationLevel: "voyd" });
  if (!patched.success) throw new Error(JSON.stringify(patched.diagnostics));
  structuredClone(patched.wasm, { transfer: [patched.wasm.buffer] });
  await warm.check({ ...release, ...options(2) });
  const edited = await compare({ ...release, ...options(3) });
  if (!edited.success) throw new Error(JSON.stringify(edited.diagnostics));
  expect(await edited.run({ entryName: "main" })).toBe(43);
  const restored = await compare(release);
  if (!restored.success) throw new Error(JSON.stringify(restored.diagnostics));
  expect(await restored.run({ entryName: "main" })).toBe(42);

  const closed = await compare({
    source,
    files: {
      "util/pkg": "pub use self::nested::answer",
      "util/nested": util(2),
      unused: "not a module",
      "unused/pkg": "also unreferenced",
    },
  });
  if (!closed.success) throw new Error(JSON.stringify(closed.diagnostics));
  expect(
    Object.keys(closed.analysis.sources).some((file) =>
      file.includes("/unused"),
    ),
  ).toBe(false);
  expect(await closed.run({ entryName: "main" })).toBe(42);
  expect(
    (
      await compare({
        ...options(2),
        files: { util: util(2), unused: "\ud800" },
      })
    ).success,
  ).toBe(true);

  // Literal calls can disappear from optimized code. A measurement
  // still needs their frames, and an exported literal remains callable.
  const constants = {
    source:
      "fn base() -> i32 = 40\npub fn two() -> i32 = 2\npub fn main() -> i32 = base() + two()",
    optimizationLevel: "voyd" as const,
    emitWasmText: true,
  };
  for (const instrument of [false, true]) {
    const result = await compare({ ...constants, instrument });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.wasmText?.includes("::base ")).toBe(instrument);
    expect(await result.run({ entryName: "two" })).toBe(2);
    expect(await result.run({ entryName: "main" })).toBe(42);
  }
}

async function borrowChecks(stage: string) {
  const sdk = await loadSelfHostedCompiler(stage);
  const result = await sdk.compile({
    instrument: true,
    optimizationLevel: "voyd",
    emitWasmText: true,
    explainCosts: true,
    source: `fn mutate(~items: Array<i32>) -> i32
  items[0] = 9
  0

pub fn probe(index: i32, change: bool) -> i32
  var items = [42]
  var result = 0
  try
    void
  finally:
    if change:
      result = items.at(mutate(~items))
    else:
      result = items.at(index)
  result + items.at(0)

fn read(d: Dict<i32, i32>, key: i32) -> i32 = d[key] ?? -1
fn change(~d: Dict<i32, i32>) -> i32
  d.set(0, 8)
  0
obj Index { value: i32 }
fn lookup(d: Dict<i32, i32>, key: Index) -> i32 = d[key.value] ?? -1
pub fn wrapped_key() -> i32
  var d = Dict<i32, i32>().set(0, 2)
  let a = lookup(d, Index { value: 0 })
  d.set(0, 4)
  let b = lookup(d, Index { value: change(~d) })
  a * 100 + b * 10 + (d[0] ?? 0)
pub fn observe(flag: bool) -> i32
  var d = Dict<i32, i32>().set(0, 2)
  let keys = [0]
  let a = read(d, if flag: keys.at(0) else: 1)
  d.set(0, 4)
  let b = read(d, if flag: change(~d) else: 0)
  a * 100 + b * 10 + (d[0] ?? 0)

obj Pair { left: i32, right: i32 }
obj Envelope { pair: Pair }
fn replace(~v: Envelope) -> i32
  v.pair = Pair { left: 100, right: 7 }
  2
pub fn update() -> i32
  var v = Envelope { pair: Pair { left: 4, right: 5 } }
  v.pair.left += replace(~v)
  v.pair.left * 10 + v.pair.right

obj Cursor { pos: i32, trail: Array<i32> }
fn next(~cursor: Cursor) -> i32
  cursor.pos += 1
  cursor.trail.push(cursor.pos)
  cursor.pos
fn prior(cursor: Cursor, n: i32) -> bool
  cursor.pos + 1 == n and cursor.trail.len() == n - 1
fn reset(~cursor: Cursor) -> i32
  cursor = Cursor { pos: 0, trail: [42] }
  2
pub fn advance() -> bool
  var cursor = Cursor { pos: 0, trail: [] }
  next(~cursor)
  let saved = cursor
  next(~cursor)
  let passed = prior(cursor, next(~cursor))
  let stored = [cursor]
  next(~cursor)
  cursor.pos += reset(~cursor)
  passed and saved.pos == 1 and saved.trail.len() == 1 and
    stored.at(0).pos == 3 and stored.at(0).trail.len() == 3 and
    cursor.pos == 6 and cursor.trail.at(0) == 42

pub fn compare(value: String) -> bool
  let slice = "aé🍏z".slice(bytes: 1, len: 6).to_string()
  slice == "é🍏" and "é🍏" == value and value == slice and
    value != "é🍎" and value != "" and "λ" == "λ" and "" == ""

fn advance_text(~s: String) -> String
  let prior = s
  s += "é"
  prior

pub fn joined(input: String) -> String
  var s = input
  let a = advance_text(~s) + "" + advance_text(~s)
  let b = s + "🍏" + a + advance_text(~s)
  a + "|" + b

pub fn bytes() -> i32
  let s = "abcé🍏z".slice(bytes: 3, len: 6)
  let view = s.to_string().to_bytes()
  view.len() + view.at(0) + view.at(5) + s.to_string().to_bytes().at(1)

fn ints() -> Array<i32> = []
pub fn independent() -> bool
  var a = ints()
  let empty = a
  var b = ints()
  a.push(3)
  let first = a
  a.clear()
  a.extend([4, 5])
  b.push(8)
  var labels = Array<String>()
  let before = labels
  labels.push("one")
  let saved = labels
  labels.clear()
  labels.extend(["two", "three"])
  empty.is_empty() and first.len() == 1 and first.at(0) == 3 and a.at(1) == 5 and
    b.len() == 1 and b.at(0) == 8 and ints().is_empty() and before.is_empty() and
    saved.at(0) == "one" and labels.at(0) == "two" and Array<String>().is_empty()

pub fn collect() -> bool
  var rows = Array<Array<i32>>()
  var row = [1]
  rows.push(row)
  let first = rows
  for n in 2..=20:
    row.push(n)
    rows.push(row)
  let all = rows
  rows = []
  rows.push([42])
  first.len() == 1 and first.at(0).len() == 1 and all.len() == 20 and
    all.at(1).len() == 2 and all.at(19).at(19) == 20 and rows.at(0).at(0) == 42

obj Batch { rows: Array<Array<i32>>, cursor: Cursor }
pub fn append_to_field() -> bool
  var batch = Batch { rows: [], cursor: Cursor { pos: 0, trail: [9] } }
  batch.cursor.trail.push(reset(~batch.cursor))
  var row = [1]
  batch.rows.push(row)
  let saved = batch
  for n in 2..=20:
    row.push(n)
    batch.rows.push(row)
    batch.cursor.trail.push(n)
  saved.rows.len() == 1 and saved.rows.at(0).len() == 1 and
    saved.cursor.trail.len() == 2 and saved.cursor.trail.at(0) == 42 and
    saved.cursor.trail.at(1) == 2 and batch.cursor.trail.at(20) == 20 and
    batch.rows.at(1).len() == 2 and batch.rows.at(19).at(19) == 20

pub fn replace_at(grow: bool) -> bool
  var labels = ["one"]
  let before = labels
  let i = if grow: 1 else: 0
  labels[i] = if grow:
    labels.push("two")
    "updated"
  else:
    "other"
  let expected = if grow: "updated" else: "other"
  before.len() == 1 and before.at(0) == "one" and labels.at(i) == expected

fn replace_number<T>(first: T, next: T) -> T
  var numbers = Array<T>()
  numbers.push(first)
  let before = numbers
  numbers[1] = if numbers.len() == 1:
    numbers.push(first)
    next
  else:
    first
  if before.len() == 1: numbers.at(1) else: first

pub fn packed(source: Array<i32>) -> bool
  var a = source
  a[0] = 7
  a.push(a.at(0))
  source.at(0) == 1 and a.at(1) == 7 and
    replace_number(1, 2) == 2 and
    replace_number(1i64, 9007199254740993i64) == 9007199254740993i64 and
    replace_number(1.0f32, 2.5f32) == 2.5f32 and
    replace_number(1.0, 3.25) == 3.25
`,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  // The captured array can be observed directly only when the index
  // calculation cannot mutate it. The other read sees the old element.
  expect(
    result.costs
      ?.filter((c) => c.owner.endsWith("::$finally") && c.kind === "snapshot")
      .map((c) => c.certainty)
      .sort(),
  ).toEqual(["avoided", "emitted"]);
  expect(await result.run({ entryName: "probe", args: [0, false] })).toBe(84);
  expect(await result.run({ entryName: "probe", args: [0, true] })).toBe(51);
  expect(result.wasmText).toContain("call $array.appendField.i32");
  expect(result.wasmText).toContain("call $array.appendField.eqref");
  expect(result.wasmText).toContain("call $concat.three");
  expect(result.wasmText).toContain("call $concat.four");
  for (const input of ["", "α", "longer than the initial buffer"]) {
    const left = input + input + "é";
    const right = input + "éé";
    expect(await result.run({ entryName: "joined", args: [input] })).toBe(
      left + "|" + right + "🍏" + left + right,
    );
  }
  for (const width of ["i32", "i64", "f32", "f64"]) {
    expect(result.wasmText).toContain(`call $array.append.${width}`);
    expect(result.wasmText).toContain(`call $array.setLocal.${width}`);
  }
  expect(await result.run({ entryName: "packed", args: [[1]] })).toBe(true);
  expect(
    await result.measure({ entryName: "observe", args: [true] }),
  ).toMatchObject({
    value: 248,
    fullTableCopies: 1,
  });
  expect(await result.measure({ entryName: "wrapped_key" })).toMatchObject({
    value: 248,
    fullTableCopies: 1,
  });
  expect(await result.run({ entryName: "observe", args: [false] })).toBe(-56);
  expect(await result.run({ entryName: "update" })).toBe(67);
  expect(await result.run({ entryName: "advance" })).toBe(true);
  expect(await result.run({ entryName: "bytes" })).toBe(6 + 0xc3 + 0x8f + 0xa9);
  expect(await result.run({ entryName: "independent" })).toBe(true);
  expect(await result.run({ entryName: "collect" })).toBe(true);
  expect(await result.run({ entryName: "append_to_field" })).toBe(true);
  for (const grow of [false, true]) {
    expect(await result.run({ entryName: "replace_at", args: [grow] })).toBe(
      true,
    );
  }
  for (const value of ["é🍏", "é🍎", "é", ""]) {
    expect(await result.run({ entryName: "compare", args: [value] })).toBe(
      value === "é🍏",
    );
  }
}
