import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { decode } from "@jridgewell/sourcemap-codec";
import {
  WasmReader,
  wasmSections,
  inlineSourceMap,
  u32,
  section,
  concat,
  blob,
  utf8,
} from "@voyd-lang/lib/wasm-sections.js";

let events, active;
export function mark(name) {
  if (events) events.push([performance.now(), name]);
}
globalThis.__voydPhase = mark;
// Use only from phases.mjs, in a dedicated process. Check every insertion
// against the compiled JS so a future refactor fails loudly rather than
// silently moving time from one phase to another.
registerHooks({
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (!url.includes("/packages/compiler/dist/")) return r;
    const path = url.split("/packages/compiler/dist/")[1];
    if (
      ![
        "analysis.js",
        "semantics/linker/index.js",
        "codegen/index.js",
        "pipeline.js",
      ].includes(path)
    )
      return r;
    let text = String(r.source);
    function before(needle, phase) {
      assert.equal(text.split(needle).length, 2, needle);
      text = text.replace(
        needle,
        'globalThis.__voydPhase("' + phase + '");' + needle,
      );
    }
    switch (path) {
      case "analysis.js":
        before("const program = link(", "resolve");
        before("analysis.view = check(", "semantics");
        break;
      case "semantics/linker/index.js":
        before("const ast = cached?", "parse");
        before("this.#parseCache?.set(file,", "resolve");
        break;
      case "pipeline.js":
        before("const output = emit(", "optimize");
        before(
          "return { success: true, ...output, analysis, diagnostics }",
          "sdk",
        );
        break;
      case "codegen/index.js":
        before("const program = new Program(", "plan");
        before("const mod = link(program)", "runtime");
        before("const debugInfo = binaryen.getDebugInfo()", "emit");
        before("program.backend.finish(runtime);", "emitFinish");
        before("validate(mod);\n        mod.runPasses(", "validate");
        before("const { artifact } = runtime", "serialize");
        before("optimizeBinaryenModule(mod,", "unexpectedOptimizer");
        break;
    }
    return { ...r, source: text };
  },
});

const origCompile = WebAssembly.compile;
WebAssembly.compile = async function (bytes, ...args) {
  if (!events) return origCompile(bytes, ...args);
  mark("v8");
  try {
    return await origCompile(bytes, ...args);
  } finally {
    mark("sdk");
  }
};
export function start(mode) {
  active = mode;
  events = [];
}
export function finish(ms) {
  const times = events;
  events = null;
  const phases = {
    sdk: 0,
    parse: 0,
    resolve: 0,
    semantics: 0,
    optimize: 0,
    plan: 0,
    emit: 0,
    runtime: 0,
    validate: 0,
    serialize: 0,
    v8: 0,
  };
  const detail = {};
  const keys = {
    assembleText: "runtime",
    read: "runtime",
    image: "runtime",
    link: "runtime",
    emitFinish: "emit",
    artifact: "serialize",
    map: "serialize",
    declarations: "sdk",
  };
  let total = 0;
  for (let i = 0; i < times.length - 1; i++) {
    const [t, name] = times[i];
    const dt = times[i + 1][0] - t;
    const key = keys[name] ?? name;
    assert(key in phases, key);
    phases[key] += dt;
    total += dt;
    detail[name] = (detail[name] ?? 0) + dt;
  }
  phases.sdk += ms - total;
  for (const k in phases)
    if (k !== "validate" || active !== "voyd")
      assert(phases[k] > 0, "missing " + k);
  const parsed = times.filter(([, name]) => name === "parse").length;
  assert.equal(times.filter(([, name]) => name === "v8").length, 1);
  for (const phase of ["semantics", "plan", "optimize"])
    assert.equal(times.filter(([, name]) => name === phase).length, 1, phase);
  return { phases, parsed, detail };
}

// Timestamps at direct call boundaries in a disposable copy of stage 3.
// The new table has one void callback per phase. The SDK still executes
// the same code and resolves the same source files as in an ordinary build.
export function instrument(bytes) {
  const parts = wasmSections(bytes);
  const get = (id) => parts.find((s) => (s.name ?? s.id) === id);
  const read = (id) => new WasmReader(get(id).payload);
  function append(id, item) {
    const r = read(id),
      n = r.u32();
    get(id).bytes = section(id, [u32(n + 1), r.bytes.subarray(r.offset), item]);
    return n;
  }
  const names = new Map();
  const r = read("name");
  assert.equal(r.u32(), 1);
  r.u32();
  for (let n = r.u32(); n--; )
    names.set(r.u32(), r.string().replace(/^fn\.\d+\.src::/, ""));
  // The start function always has signature () -> ().
  const start = read(8).u32(),
    decl = read(3);
  decl.u32();
  for (let i = 0; i < start; i++) decl.u32();
  const voidType = decl.u32();
  const locations = JSON.parse(
    inlineSourceMap(get("sourceMappingURL").payload),
  );
  const actions = {
    "compiler.voyd": {
      "binary::read_runtime": ["read", "resolve"],
      "semantics::analyze": ["semantics", "optimize"],
      "interfaces::index_declarations": ["declarations", "sdk"],
    },
    "module_syntax.voyd": { "parser::parse": ["parse", "resolve"] },
    "linker.voyd": {
      "suspension::analyze_suspension": ["plan"],
      "storage::storage": [null, "emit"],
      "metadata::image": ["image", "link"],
      "runtime_link::link_runtime": [null, "serialize"],
      "artifact::artifact": ["artifact", "serialize"],
      "source_map::source_map": ["map", "serialize"],
    },
  };
  const marks = [],
    callbacks = [];
  function insert(offset, phase) {
    if (!phase) return;
    let id = callbacks.indexOf(phase);
    if (id < 0) id = callbacks.push(phase) - 1;
    marks.push({ offset, id });
  }
  for (const [offset, file] of decode(locations.mappings)[0]) {
    const targets = actions[locations.sources[file]?.slice(5)];
    if (!targets || bytes[offset] !== 0x10) continue;
    const call = new WasmReader(bytes, offset + 1);
    const name = names.get(call.u32());
    if (!Object.hasOwn(targets, name)) continue;
    const [before, after] = targets[name];
    insert(offset, before);
    insert(call.offset, after);
  }
  const table = append(4, Uint8Array.of(0x70, 0, callbacks.length));
  append(7, concat([blob(utf8("__phases")), Uint8Array.of(1), u32(table)]));
  const code = get(10),
    input = new WasmReader(bytes, code.payload.byteOffset - bytes.byteOffset);
  const count = input.u32(),
    bodies = [u32(count)];
  let next = 0;
  for (let n = 0; n < count; n++) {
    const size = input.u32(),
      end = input.offset + size,
      pieces = [];
    while (next < marks.length && marks[next].offset < end) {
      const { offset, id } = marks[next++];
      assert(offset >= input.offset && id < 64);
      pieces.push(
        bytes.subarray(input.offset, offset),
        Uint8Array.of(0x41, id, 0x11),
        u32(voidType),
        u32(table),
      );
      input.offset = offset;
    }
    pieces.push(bytes.subarray(input.offset, end));
    bodies.push(blob(concat(pieces)));
    input.offset = end;
  }
  assert.equal(next, marks.length);
  code.bytes = section(10, bodies);
  const compiler = new WebAssembly.Module(
    concat([bytes.subarray(0, 8), ...parts.map((s) => s.bytes)]),
  );
  // Re-export the JS callback as a Wasm function for the funcref table.
  const name = blob(utf8("f"));
  const wrapper = new WebAssembly.Module(
    concat([
      bytes.subarray(0, 8),
      section(1, [Uint8Array.of(1, 0x60, 0, 0)]), // one () -> () function type
      section(2, [u32(1), blob(utf8("m")), name, Uint8Array.of(0, 0)]),
      section(7, [u32(1), name, Uint8Array.of(0, 0)]),
    ]),
  );
  const fns = callbacks.map(
    (key) =>
      new WebAssembly.Instance(wrapper, { m: { f: () => mark(key) } }).exports
        .f,
  );
  const Base = WebAssembly.Instance;
  WebAssembly.Instance = class extends Base {
    constructor(mod, imports) {
      super(mod, imports);
      if (mod === compiler)
        fns.forEach((f, i) => this.exports.__phases.set(i, f));
    }
  };
  return compiler;
}
