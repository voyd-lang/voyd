import type { Diagnostic, SourceFile } from "@voyd-lang/compiler";
import {
  compilerModule,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import {
  createCompilerSession,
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
import type { PostLinkCache } from "./selfhost/post-link.js";
import type { CompileOptions, CreateSdkOptions } from "./shared.js";
import type {
  PerformanceCost,
  SelfHostedAnalysis,
  SelfHostedDeclaration as Declaration,
  SelfHostedInspection,
  SelfHostedResult,
  SelfHostedSyntax,
  SelfHostedView,
} from "./selfhost/types.js";
export type * from "./selfhost/types.js";
import {
  normalizePath,
  SourceError,
  useParseCache,
  type SourceInputs as Inputs,
  type SourceLoader,
} from "./sources.js";
import type { RunIsolated } from "./sandbox.js";

export type SelfHostedInputs = CreateSdkOptions & {
  compiler: WebAssembly.Module | Uint8Array;
  runtime: Uint8Array;
  instrumentedRuntime?: Uint8Array;
};

/** Run the Voyd compiler as a guest. Both the compiler and the matching
 * relocatable runtime are trusted build inputs. Each build gets a fresh
 * read-only capability scoped to its source roots. Cached analysis belongs
 * only to this compiler. */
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
  const session = useParseCache(inputs)
    ? createCompilerSession(wasm)
    : undefined;
  const entries = readArtifact(wasm).exports;
  const incremental =
    session && (entries.compile_edits || entries.compile_changes);
  const update = entries.compile_edits
    ? ("compile_edits" as const)
    : ("compile_changes" as const);
  const postLinkCache: PostLinkCache | undefined = session ? {} : undefined;
  let lastIndex: SelfHostedAnalysis["modules"] | undefined;
  let generation = 0;
  async function project({
    entryName,
    inputs,
    sources,
    namespace = "",
    explainCosts = false,
  }: {
    entryName:
      | "compile_project"
      | "inspect_project"
      | "document_project"
      | "check_project";
    inputs: Inputs;
    sources: Record<string, string>;
    namespace?: string;
    explainCosts?: boolean;
  }) {
    if (explainCosts && !entries.compile_explained)
      throw new TypeError("This compiler does not support cost reports");
    const object = inputs.instrument ? instrumentedRuntime : runtime;
    if (!object)
      throw new TypeError(
        "Instrumentation requires an instrumented runtime object",
      );
    const entry = inputs.entryPath;
    const root = inputs.sourceRoot!;
    sources[entry] = inputs.source!;
    const checkOnly = entryName === "check_project";
    const compile = entryName === "compile_project" || checkOnly;
    const cachedEntry =
      !explainCosts &&
      compile &&
      entries.compile_session &&
      (session || checkOnly)
        ? ("compile_session" as const)
        : entryName === "inspect_project" && entries.inspect_session && session
          ? ("inspect_session" as const)
          : undefined;
    const workspace =
      cachedEntry ||
      (entryName === "compile_project" && entries.compile_workspace)
        ? workspaceFiles(inputs)
        : undefined;
    const request = {
      entry,
      root,
      files: workspace ?? [{ file: entry, source: inputs.source }],
      packages: [],
      include_tests: inputs.includeTests ?? false,
      optimize: inputs.optimize ?? false,
    };
    // Only the immediately preceding successful compile can supply an
    // index. An inspection, a failed load or a parallel checkout starts
    // with a full transfer. The guest alone decides which files match.
    const current = ++generation;
    const previous =
      !explainCosts && compile && (!checkOnly || cachedEntry)
        ? lastIndex
        : undefined;
    lastIndex = undefined;
    const invocation = cachedEntry
      ? {
          entryName: cachedEntry,
          args: [
            request,
            object,
            {
              workspace: !!workspace,
              all_tests: inputs.testScope === "all",
              changes: !!previous,
              check_only: checkOnly,
              cache: !!session,
            },
          ],
          grants: [reader(inputs, sources)],
        }
      : explainCosts
        ? {
            entryName: "compile_explained" as const,
            args: [request, object, inputs.testScope === "all", !!workspace],
            grants: [reader(inputs, sources)],
          }
        : workspace
          ? {
              entryName: "compile_workspace" as const,
              args: [request, object, inputs.testScope === "all", !!previous],
            }
          : {
              entryName: previous
                ? update
                : entryName === "check_project"
                  ? ("inspect_project" as const)
                  : entryName,
              args: [
                request,
                object,
                entryName === "document_project"
                  ? namespace
                  : inputs.testScope === "all",
              ],
              grants: [reader(inputs, sources)],
            };
    const raw = session
      ? await session(invocation)
      : await runWasm({ ...invocation, wasm });
    if (!compile) return raw;
    if (checkOnly && !cachedEntry) {
      const inspected = raw as Checked;
      return { analysis: analysisOf(inspected, inspected.diagnostics) };
    }
    const explained = explainCosts
      ? (raw as { project: Project; costs: PerformanceCost[] })
      : undefined;
    const changes =
      !explained && (cachedEntry || previous || workspace)
        ? (raw as Changes)
        : undefined;
    const project = explained?.project ?? changes?.project ?? (raw as Project);
    const { output, api } = project;
    const analysis = analysisOf(
      project,
      output.diagnostics,
      previous && changes ? { previous, changes } : undefined,
    );
    if (
      incremental &&
      generation === current &&
      output.success &&
      Object.keys(analysis.modules).length === project.sources.length
    )
      lastIndex = analysis.modules;
    return { output, api, analysis, costs: explained?.costs };
  }
  return {
    ...host(isolate),
    /** Inspect the last project load on this compiler. Older bootstrap stages
     * and compilerCache "none" do not provide session statistics. */
    async parseCacheStats() {
      const stats = (await session?.({ entryName: "parse_cache_stats" })) as
        | { parsed: number; reused: number; reused_declarations: number }
        | undefined;
      if (stats)
        return {
          parsed: stats.parsed,
          reused: stats.reused,
          reusedDeclarations: stats.reused_declarations,
        };
    },
    /** Work performed by the last session check or compilation. */
    async semanticCacheStats() {
      const stats = (await session?.({ entryName: "semantic_cache_stats" })) as
        | {
            signatures: number;
            reused_signatures: number;
            checked_bodies: number;
            reused_bodies: number;
            invalidated_bodies: number;
            emitted: number;
            reused_emission: number;
          }
        | undefined;
      if (stats)
        return {
          signatures: stats.signatures,
          reusedSignatures: stats.reused_signatures,
          checkedBodies: stats.checked_bodies,
          reusedBodies: stats.reused_bodies,
          invalidatedBodies: stats.invalidated_bodies,
          emitted: stats.emitted,
          reusedEmission: stats.reused_emission,
        };
    },
    /** Parse one file without resolving any dependencies. */
    async parse(input: SourceFile): Promise<SelfHostedSyntax> {
      const invocation = { entryName: "parse_file", args: [input] } as const;
      return (
        session ? session(invocation) : runWasm({ ...invocation, wasm })
      ) as Promise<SelfHostedSyntax>;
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
    /** Check the project and return its declaration index and diagnostics.
     * Skip code generation and the recursive inspection projection. */
    async check(options: CompileOptions): Promise<SelfHostedAnalysis> {
      const sources: Record<string, string> = Object.create(null);
      try {
        const result = (await project({
          entryName: "check_project",
          inputs: load(options),
          sources,
        })) as { analysis: SelfHostedAnalysis };
        return result.analysis;
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        return { diagnostics: [error.diagnostic], sources, modules: {} };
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
    async compile(
      options: CompileOptions & { explainCosts?: boolean },
    ): Promise<SelfHostedResult> {
      const sources: Record<string, string> = Object.create(null);
      try {
        const inputs = load(options);
        const {
          output: result,
          api,
          analysis,
          costs,
        } = (await project({
          entryName: "compile_project",
          explainCosts: options.explainCosts,
          inputs,
          sources,
        })) as Pick<Project, "output" | "api"> & {
          analysis: SelfHostedAnalysis;
          costs?: PerformanceCost[];
        };
        const { diagnostics } = result;
        if (!result.success) return { success: false, diagnostics, analysis };
        const { wasm, wasmText } =
          inputs.optimize && inputs.optimizeWasm !== false
            ? (await import("./selfhost/post-link.js")).postLink(
                result.wasm,
                inputs.emitWasmText,
                postLinkCache,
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
          ...(costs && { costs }),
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
type Changes = {
  project: Project;
  unchanged: string[];
  edits?: { file: string; prefix: number; suffix: number }[];
};

function analysisOf(
  graph: Graph,
  diagnostics: Diagnostic[],
  cache?: { previous: SelfHostedAnalysis["modules"]; changes: Changes },
): SelfHostedAnalysis {
  // The host can probe both a facade and an ordinary module. Only the
  // graph selected by the compiler belongs to the analysis.
  const sources: Record<string, string> = Object.create(null);
  const modules: Record<string, SelfHostedAnalysis["modules"][string]> =
    Object.create(null);
  const byFile = new Map<string, Declaration[]>();
  const unchanged = new Set(cache?.changes.unchanged);
  for (const { file, source } of graph.sources) {
    sources[file] = source;
    if (cache && unchanged.has(file)) {
      if (!Object.hasOwn(cache.previous, file))
        throw new Error(`Missing declaration index for ${file}`);
      modules[file] = cache.previous[file]!;
    } else {
      const declarations: Declaration[] = [];
      byFile.set(file, declarations);
      modules[file] = Object.freeze({ declarations });
    }
  }
  for (const item of graph.declarations) {
    Object.freeze(item.span);
    Object.freeze(item.name_span);
    byFile.get(item.span.file)?.push(Object.freeze(item));
  }
  // Only the parser can establish where a declaration group starts and
  // whether UTF-16 spans still agree. Splice exactly its two ranges.
  if (cache) {
    for (const { file, prefix, suffix } of cache.changes.edits ?? []) {
      const old = cache.previous[file]?.declarations;
      const changed = byFile.get(file);
      if (
        !old ||
        !changed ||
        prefix < 0 ||
        suffix < 0 ||
        prefix + suffix > old.length
      )
        throw new Error(`Invalid declaration edit for ${file}`);
      const declarations = old
        .slice(0, prefix)
        .concat(changed, old.slice(old.length - suffix));
      modules[file] = Object.freeze({
        declarations: Object.freeze(declarations),
      });
    }
  }
  for (const entries of byFile.values()) Object.freeze(entries);
  // File names are data, including any keys inherited from Object.
  Object.setPrototypeOf(sources, Object.prototype);
  Object.setPrototypeOf(modules, Object.prototype);
  return { sources, diagnostics, modules: Object.freeze(modules) };
}

type Lookup = { module: string; package_name: string; path: string };
type File = { file: string; source: string; module: string };
const identifier = /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u;
const modulePath = (path: string) =>
  path.endsWith(".voyd") &&
  path
    .slice(0, -5)
    .split("/")
    .every((part) => identifier.test(part));

// Send small virtual trees once instead of round-tripping candidate paths
// for every possible import. Bound speculative transfer of unused sources.
// Fall back to individual probes for non-module paths and package layouts.
function workspaceFiles(inputs: Inputs): SourceFile[] | undefined {
  if (!inputs.workspace) return;
  const root = inputs.sourceRoot!;
  const prefix = root.endsWith("/") ? root : root + "/";
  const files = [{ file: inputs.entryPath, source: inputs.source! }];
  // The editor stress project has 99,001 functions in about four
  // million UTF-16 code units. Count every extra path and source.
  let budget = 4 * 1024 * 1024;
  for (const [file, source] of inputs.workspace) {
    if (file === inputs.entryPath) continue;
    // An unused editor buffer must not introduce a host encoding error.
    if (typeof source !== "string" || /[\ud800-\udfff]/u.test(source)) return;
    budget -= file.length + source.length;
    if (budget < 0 || !file.startsWith(prefix)) return;
    const path = file.slice(prefix.length);
    if (path.startsWith("pkg/") || path.includes("/pkg/") || !modulePath(path))
      return;
    files.push({ file, source });
  }
  return files;
}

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
        if (!modulePath(path)) continue;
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
