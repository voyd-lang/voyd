// No compiler dependency. Rebuilding from a previous stage uses the public
// Wasm host and the same virtual source tree as the initial seed.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { sourceRoot } from "./inputs.mjs";

export const buildRoot = resolve(import.meta.dirname, "../../build/selfhost");

export function compilerSources(directory = sourceRoot) {
  // The source path is in diagnostics, the module ABI and source maps. Never
  // embed a local checkout path or use filesystem iteration order.
  const root = "/src";
  const files = readdirSync(directory, { recursive: true })
    .map((name) => name.replaceAll("\\", "/"))
    // The standalone runtime builder has its own entry and source bundle.
    .filter((name) => name.endsWith(".voyd") && !name.startsWith("runtime/"))
    .sort()
    .map((name) => ({
      file: root + "/" + name,
      source: readFileSync(join(directory, name), "utf8"),
    }));
  return {
    entry: root + "/compiler.voyd",
    root,
    files,
    packages: [],
    include_tests: false,
    optimize: true,
  };
}

export async function compile({ compiler, runtime, request }) {
  const { runWasm } = await import("@voyd-lang/sdk/js-host");
  return runWasm({
    wasm: compiler,
    entryName: "compile",
    args: [request, runtime],
  });
}

export function diagnostics(request, result) {
  return result.diagnostics
    .map(({ code, span, message }) => {
      const source = request.files.find((f) => f.file === span.file)?.source;
      const prefix = source?.slice(0, span.start).split(/\r\n?|\n/);
      const where = prefix
        ? `:${prefix.length}:${prefix.at(-1).length + 1}`
        : `@${span.start}`;
      return `${span.file}${where} ${code} ${message}`;
    })
    .join("\n");
}
