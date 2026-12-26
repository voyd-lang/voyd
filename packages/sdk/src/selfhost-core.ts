import type {
  CompileOptions as Inputs,
  Diagnostic,
  SourceFile,
} from "@voyd-lang/compiler";
import {
  compilerModule,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import {
  externalContracts,
  grant,
  readArtifact,
  runWasm,
} from "@voyd-lang/js-host";
import {
  bindCapabilities,
  selectExternals,
  type PublicCapabilities,
} from "./bindings.js";
import {
  documentationOf,
  type Documentation,
} from "./selfhost/documentation.js";
import { host, program } from "./program.js";
import type { CompileOptions } from "./shared.js";
import type {
  SelfHostedAnalysis,
  SelfHostedDeclaration as Declaration,
  SelfHostedInspection,
  SelfHostedResult,
  SelfHostedSyntax,
  SelfHostedView,
} from "./selfhost/types.js";
export type * from "./selfhost/types.js";
import { normalizePath, SourceError, type SourceLoader } from "./sources.js";
import type { RunIsolated } from "./sandbox.js";

export type SelfHostedInputs = {
  compiler: WebAssembly.Module | Uint8Array;
  runtime: Uint8Array;
  instrumentedRuntime?: Uint8Array;
};

/** Run the Voyd compiler as a guest. Both the compiler and the matching
 * relocatable runtime are trusted build inputs. Each build gets a fresh
 * instance with a single read-only capability scoped to the source roots. */
export function createSelfHostedCore(
  inputs: SelfHostedInputs,
  load: SourceLoader,
  isolate: RunIsolated,
) {
  const wasm = compilerModule(inputs.compiler);
  const runtime = Uint8Array.from(inputs.runtime);
  const instrumentedRuntime =
    inputs.instrumentedRuntime && Uint8Array.from(inputs.instrumentedRuntime);
  validateRuntimeObjects(runtime, instrumentedRuntime);
  async function project({
    entryName,
    inputs,
    sources,
    namespace = "",
  }: {
    entryName: "compile_project" | "inspect_project" | "document_project";
    inputs: Inputs;
    sources: Record<string, string>;
    namespace?: string;
  }) {
    const object = inputs.instrument ? instrumentedRuntime : runtime;
    if (!object)
      throw new TypeError(
        "Instrumentation requires an instrumented runtime object",
      );
    const entry = inputs.entryPath;
    const root = inputs.sourceRoot!;
    sources[entry] = inputs.source!;
    const request = {
      entry,
      root,
      files: [{ file: entry, source: inputs.source }],
      packages: [],
      include_tests: inputs.includeTests ?? false,
      optimize: inputs.optimize ?? false,
    };
    return runWasm({
      wasm,
      entryName,
      args: [
        request,
        object,
        entryName === "document_project"
          ? namespace
          : inputs.testScope === "all",
      ],
      grants: [reader(inputs, sources)],
    });
  }
  return {
    ...host(isolate),
    /** Parse one file without resolving any dependencies. */
    async parse(input: SourceFile): Promise<SelfHostedSyntax> {
      return runWasm({
        wasm,
        entryName: "parse_file",
        args: [input],
      }) as Promise<SelfHostedSyntax>;
    },
    /** Collect signatures and comments for the public export graph. */
    async document({
      namespace,
      ...options
    }: CompileOptions & { namespace?: string }) {
      try {
        const result = (await project({
          entryName: "document_project",
          inputs: load(options),
          sources: Object.create(null),
          namespace,
        })) as Documentation;
        return documentationOf(result);
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        return documentationOf({
          entry: namespace ?? "src",
          modules: [],
          diagnostics: [error.diagnostic],
        });
      }
    },
    /** Inspect the resolved program before code generation. */
    async analyze(options: CompileOptions): Promise<SelfHostedInspection> {
      const sources: Record<string, string> = Object.create(null);
      try {
        const result = (await project({
          entryName: "inspect_project",
          inputs: load(options),
          sources,
        })) as Checked;
        return {
          ...analysisOf(result, result.diagnostics),
          view: result.view,
          api: result.api,
        };
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        return { diagnostics: [error.diagnostic], sources, modules: {} };
      }
    },
    async compile(options: CompileOptions): Promise<SelfHostedResult> {
      const sources: Record<string, string> = Object.create(null);
      try {
        const inputs = load(options);
        const compiled = (await project({
          entryName: "compile_project",
          inputs,
          sources,
        })) as Project;
        const { output: result, api } = compiled;
        const { diagnostics } = result;
        const analysis = analysisOf(compiled, diagnostics);
        if (!result.success) return { success: false, diagnostics, analysis };
        const { wasm, wasmText } =
          inputs.optimize && inputs.optimizeWasm !== false
            ? (await import("./selfhost/post-link.js")).postLink(
                result.wasm,
                inputs.emitWasmText,
              )
            : {
                wasm: result.wasm,
                wasmText: inputs.emitWasmText
                  ? await disassemble(result.wasm)
                  : undefined,
              };
        const module = await WebAssembly.compile(
          wasm as Uint8Array<ArrayBuffer>,
        );
        const artifact = readArtifact(module);
        return {
          success: true,
          wasm,
          diagnostics,
          analysis,
          artifact,
          tests: artifact.tests,
          get capabilities() {
            return bindCapabilities(api.capabilities, artifact);
          },
          get external() {
            const functions = externalContracts(artifact);
            const declarations = selectExternals(
              new Set(api.externals),
              functions,
            );
            return { functions, declarations };
          },
          ...(wasmText !== undefined && { wasmText }),
          ...program(module, isolate),
        };
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        const diagnostics = [error.diagnostic];
        return {
          success: false,
          diagnostics,
          analysis: { sources, diagnostics, modules: {} },
        };
      }
    },
  };
}

type Graph = {
  sources: SourceFile[];
  api: { capabilities: PublicCapabilities; externals: string[] };
  declarations: Declaration[];
};
type Checked = Graph & { diagnostics: Diagnostic[]; view: SelfHostedView };
type Project = Graph & {
  output: { success: boolean; wasm: Uint8Array; diagnostics: Diagnostic[] };
};

function analysisOf(
  graph: Graph,
  diagnostics: Diagnostic[],
): SelfHostedAnalysis {
  // The host can probe both a facade and an ordinary module. Only the
  // graph selected by the compiler belongs to the analysis.
  const sources = Object.fromEntries(
    graph.sources.map(({ file, source }) => [file, source]),
  );
  const byFile = new Map<string, Declaration[]>();
  for (const file of Object.keys(sources)) byFile.set(file, []);
  for (const item of graph.declarations) {
    Object.freeze(item.span);
    Object.freeze(item.name_span);
    byFile.get(item.span.file)?.push(Object.freeze(item));
  }
  const modules = Object.freeze(
    Object.fromEntries(
      [...byFile].map(([file, entries]) => [
        file,
        Object.freeze({ declarations: Object.freeze(entries) }),
      ]),
    ),
  );
  return { sources, diagnostics, modules };
}

type Lookup = { module: string; package_name: string; path: string };
type File = { file: string; source: string; module: string };
const identifier = /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u;

function reader(inputs: Inputs, sources: Record<string, string>) {
  const roots = new Map<string, string | undefined>([["", inputs.sourceRoot]]);
  const missing = new Set<string>();
  return grant.handler(
    "voyd.compiler.sources.read",
    (control, lookups: Lookup[]) => {
      const found: File[] = [];
      for (const { module, package_name: name, path } of lookups) {
        // Quoted source identifiers can contain punctuation. They are
        // never filesystem components, even when used in a qualified name.
        if (
          !path.endsWith(".voyd") ||
          !path
            .slice(0, -5)
            .split("/")
            .every((part) => identifier.test(part))
        )
          continue;
        if (!roots.has(name)) {
          if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name)) continue;
          const root = Object.hasOwn(inputs.packages ?? {}, name)
            ? inputs.packages![name]
            : inputs.resolvePackage?.(name);
          roots.set(name, root);
        }
        const root = roots.get(name);
        if (!root) continue;
        const file = normalizePath(path, root);
        if (missing.has(file)) continue;
        const source = sources[file] ?? inputs.readFile?.(file);
        if (source === undefined) {
          missing.add(file);
          continue;
        }
        sources[file] = source;
        found.push({ module, file, source });
      }
      return control.tail(found);
    },
  );
}

async function disassemble(wasm: Uint8Array) {
  const { default: binaryen } = await import("binaryen");
  const module = binaryen.readBinary(wasm);
  try {
    return module.emitText();
  } finally {
    module.dispose();
  }
}
