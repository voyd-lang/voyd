import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { formatVoydStack } from "@voyd-lang/sdk";
import {
  createSelfHostedCompiler,
  loadSelfHostedCompiler,
} from "@voyd-lang/sdk/selfhost";

const root = resolve(import.meta.dirname, "../..");
const bootstrap = "scripts/selfhost/bootstrap.mjs";
const sourceFlags = ["--conditions=voyd-source", "--import", "tsx"];

// Reuse a single full bootstrap (about seventeen seconds including the
// independent rebuild on an Apple Silicon development machine).
it("reaches an import-free fixed point and can rebuild without the seed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voyd-selfhost-"));
  try {
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [...sourceFlags, ...args], {
        cwd: root,
        stdio: "pipe",
      });
    run(bootstrap, "--out", dir);
    const file = join(dir, "stage3.wasm");
    const bytes = readFileSync(file);
    expect(bytes.includes(Buffer.from(root))).toBe(false);
    expect(bytes.equals(readFileSync(join(dir, "stage2.wasm")))).toBe(true);
    expect(bytes.equals(readFileSync(join(dir, "stage1.wasm")))).toBe(false);
    const module = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    expect(WebAssembly.Module.exports(module).map((e) => e.name)).toEqual(
      expect.arrayContaining([
        "compile",
        "compile_project",
        "inspect_project",
        "document_project",
        "parse_file",
      ]),
    );

    // The previous compiler only needs its matching ordinary runtime.
    // Both objects must be regenerated from source without the seed.
    const normal = readFileSync(join(dir, "runtime.wasm"));
    const measured = readFileSync(join(dir, "runtime-instrumented.wasm"));
    expect(normal.equals(measured)).toBe(false);
    rmSync(join(dir, "runtime-instrumented.wasm"));
    const other = join(dir, "rebuilt");
    run(
      "--import",
      "./scripts/testing/selfhost-only.mjs",
      bootstrap,
      "--from",
      file,
      "--out",
      other,
    );
    const rebuilt = join(other, "stage3.wasm");
    expect(bytes.equals(readFileSync(rebuilt))).toBe(true);
    expect(normal.equals(readFileSync(join(other, "runtime.wasm")))).toBe(true);
    expect(
      measured.equals(readFileSync(join(other, "runtime-instrumented.wasm"))),
    ).toBe(true);

    // A changed input must be rechecked even when the module is reused.
    const compiler = await loadSelfHostedCompiler(rebuilt);
    const options = {
      entryPath: "main.voyd",
      files: {
        "main.voyd": "use src::util::answer\npub fn main() -> i32 = answer()",
        "util.voyd": "pub fn answer() -> i32 = 42",
      },
    };
    const program = await compiler.compile(options);
    if (!program.success) throw new Error(JSON.stringify(program.diagnostics));
    const inspection = await compiler.analyze(options);
    expect(inspection.diagnostics).toEqual([]);
    expect(inspection.sources).toEqual(program.analysis.sources);
    expect(inspection.modules).toEqual(program.analysis.modules);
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
      phase: "parse",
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

    // Release and the legacy optimize flag use the same post-link step.
    // Give the reader multiple mapped calls with the same target.
    const sourceProgram = {
      source: `fn inc(n: i32) -> i32 = n + 1
pub fn main(n: i32) -> i32
  let value = inc(inc(n))
  value
pub fn bounds(n: i32) -> i32
  "a".to_bytes().at(n)`,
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
      WebAssembly.Module.customSections(mod, name).map(
        (s) => new Uint8Array(s),
      );
    expect(sections(release.module, ABI_SECTION)).toEqual(
      sections(linked.module, ABI_SECTION),
    );
    expect(sections(release.module, "sourceMappingURL")).toHaveLength(1);
    const call = { entryName: "main", args: [40] };
    const measurement = await release.measure(call);
    expect(measurement.value).toBe(42);
    expect(measurement).toEqual(await linked.measure(call));
    for (const [entryName, argument, location] of [
      ["main", 2147483647, "3:19"],
      ["main", 2147483646, "3:15"],
      ["bounds", 2, "6:3"],
    ] as const) {
      const error = await release
        .run({ entryName, args: [argument] })
        .catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(formatVoydStack(error as Error, release.wasm)).toContain(
        "main.voyd:" + location + ")",
      );
    }

    // A bad input must not replace the last good stage in the target.
    expect(() =>
      createSelfHostedCompiler({ compiler: module, runtime: measured }),
    ).toThrow(/runtime instrumentation/);
    expect(() =>
      createSelfHostedCompiler({
        compiler: program.module,
        runtime: measured,
      }),
    ).toThrow(/Missing compiler entry/);
    // A copied object might have no build.json. Reject a different linker
    // format both on SDK construction and in a direct call to the guest.
    const runtime = readFileSync(join(dir, "runtime.wasm"));
    const [table] = WebAssembly.Module.customSections(
      new WebAssembly.Module(runtime),
      "voyd.runtime",
    );
    const version = runtime.indexOf(Buffer.from(table!));
    expect(version).toBeGreaterThan(0);
    runtime[version] = 0;
    expect(() =>
      createSelfHostedCompiler({ compiler: module, runtime }),
    ).toThrow(/runtime object version/);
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
    writeFileSync(join(dir, "runtime.wasm"), measured);
    await expect(loadSelfHostedCompiler(file)).rejects.toThrow(
      /runtime has changed/,
    );
    expect(() => run(bootstrap, "--from", file, "--out", other)).toThrow(
      /runtime has changed/,
    );
    expect(readFileSync(rebuilt).equals(bytes)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
