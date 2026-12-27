import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type {
  ConformanceCompileResult,
  ConformanceCompilerAdapter,
  ConformanceDiagnostic,
} from "./compiler-adapter.js";
import { loadCompilerAdapter } from "./load-compiler-adapter.js";
import {
  loadConformanceManifest,
  resolveConformanceEntry,
  type ConformanceCase,
  type DiagnosticExpectation,
} from "./manifest.js";

export const registerConformanceTests = (): void => {
  let adapter: Promise<ConformanceCompilerAdapter> | undefined;
  for (const suite of loadConformanceManifest().suites) {
    const entryPath = resolveConformanceEntry(suite.entry);
    let firstDiagnostics: ConformanceDiagnostic[] | undefined;

    describe.each(suite.modes)(`${suite.id} / %s`, (mode) => {
      let pending: Promise<ConformanceCompileResult> | undefined;

      const compile = async () => {
        const compiler = await (adapter ??= loadCompilerAdapter());
        const result = await compiler.compile({
          entryPath,
          optimize: mode === "optimized",
        });
        if (result.success) return result;
        if (firstDiagnostics)
          expect(result.diagnostics).toEqual(firstDiagnostics);
        firstDiagnostics ??= result.diagnostics;
        return result;
      };

      for (const item of suite.cases) {
        it(`${item.id} / ${item.title}`, async () => {
          // A thrown compiler error must fail each affected case, even if it
          // expected a well-formed diagnostic. Share one build for this mode.
          const result = await (pending ??= compile());
          await checkCase(result, item, entryPath);
        });
      }

      afterAll(() => {
        pending = undefined;
      });
    });
  }
};

const checkCase = async (
  result: ConformanceCompileResult,
  item: ConformanceCase,
  entryPath: string,
): Promise<void> => {
  const expectation = item.expect;
  if (expectation.kind === "diagnostic") {
    if (result.success)
      throw new Error(`Expected rejection at ${expectation.at}`);
    checkDiagnostic(result.diagnostics, expectation, entryPath);
    return;
  }
  if (!result.success) {
    throw new Error(
      result.diagnostics
        .map(
          ({ code, message, span }) =>
            `${span?.file}@${span?.start} ${code} ${message}`,
        )
        .join("\n"),
    );
  }

  if (expectation.kind === "wasm") {
    const module = await WebAssembly.compile(Uint8Array.from(result.wasm));
    const exports = WebAssembly.Module.exports(module);
    for (const name of expectation.functions) {
      expect(exports).toContainEqual({ name, kind: "function" });
    }
    for (const name of expectation.forbiddenFunctions ?? []) {
      expect(exports).not.toContainEqual({ name, kind: "function" });
    }
    for (const kind of expectation.forbiddenExports) {
      expect(exports.map((item) => item.kind)).not.toContain(kind);
    }
    for (const imported of WebAssembly.Module.imports(module)) {
      expect(expectation.forbiddenImports).not.toContain(imported.module);
    }
    return;
  }

  if (!item.entryName) throw new Error(`Missing entryName for ${item.id}`);
  const run = await result.program.run({
    entryName: item.entryName,
    host: item.host,
  });
  expect(run.interactions).toEqual(item.interactions ?? []);

  if (expectation.kind === "panic" || expectation.kind === "cancelled") {
    if (run.success)
      throw new Error(`Expected ${expectation.kind} for ${item.id}`);
    if (expectation.kind === "cancelled") {
      expect(run.trap.name).toBe("CancelledRunError");
    } else {
      expect(run.trap.name).toBe("VoydPanic");
      expect(run.trap.message.toLowerCase()).toContain(expectation.reason);
    }
    expect(run.trap.suppressed ?? []).toEqual(expectation.suppressed ?? []);
    return;
  }
  if (expectation.kind !== "equals")
    throw new Error(`Invalid expectation for ${item.id}`);
  if (!run.success) throw new Error(`${run.trap.name} ${run.trap.message}`);
  expect(run.value).toEqual(expectation.value);
};

const checkDiagnostic = (
  diagnostics: ConformanceDiagnostic[],
  requirement: DiagnosticExpectation,
  entryPath: string,
): void => {
  const file = requirement.file
    ? resolveConformanceEntry(requirement.file)
    : entryPath;
  const source = readFileSync(file, "utf8");
  const start = source.indexOf(requirement.at);
  const end = start + requirement.at.length;
  if (start < 0 || source.lastIndexOf(requirement.at) !== start) {
    throw new Error(
      `Diagnostic target must occur once in ${file}: ${requirement.at}`,
    );
  }

  const matches = diagnostics.filter(({ code, message, span }) => {
    if (!span || code !== requirement.code) return false;
    if (requirement.mentions?.some((text) => !message.includes(text)))
      return false;
    if (resolve(dirname(entryPath), span.file) !== file) return false;
    if (span.start < 0 || span.end > source.length || span.end < span.start)
      return false;
    return requirement.exact
      ? span.start === start && span.end === end
      : span.start < end && (span.end > start || span.start === start);
  });
  const actual = expect(matches, JSON.stringify({ requirement, diagnostics }));
  if (requirement.single) actual.toHaveLength(1);
  else actual.not.toHaveLength(0);
};
