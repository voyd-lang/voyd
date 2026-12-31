import type { Diagnostic, SourceFile } from "./diagnostics.js";
import {
  compilerModule,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import {
  createCompilerSession,
  externalContracts,
  readArtifact,
  runWasm,
} from "@voyd-lang/js-host";
import {
  cloneModule,
  createArtifactReader,
} from "@voyd-lang/js-host/artifact.js";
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
import {
  unpackDeclarations,
  type DeclarationIndex,
} from "./selfhost/declaration-index.js";
import type { CachedImage, PostLinkCache } from "./selfhost/post-link.js";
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
  SourceError,
  useParseCache,
  type SourceInputs as Inputs,
  type SourceLoader,
} from "./sources.js";
import { reader, workspaceFiles } from "./project-sources.js";
import { checkSource, DeniedDependency } from "./source-policy.js";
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
  validateRuntimeObjects(runtime, instrumentedRuntime, wasm);
  const session = useParseCache(inputs)
    ? createCompilerSession(wasm)
    : undefined;
  const artifactFor = session ? createArtifactReader() : readArtifact;
  const entries = readArtifact(wasm).exports;
  const incremental =
    session && (entries.compile_edits || entries.compile_changes);
  const update = entries.compile_edits
    ? ("compile_edits" as const)
    : ("compile_changes" as const);
  const postLinkCache: PostLinkCache | undefined = session ? {} : undefined;
  let lastIndex: SelfHostedAnalysis["modules"] | undefined;
  let lastImage: LinkedImage | WeakRef<LinkedImage> | undefined;
  let generation = 0;
  async function project({
    entryName,
    inputs,
    sources,
    namespace = "",
    explainCosts = false,
    release = false,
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
    release?: boolean;
  }) {
    if (explainCosts && !entries.compile_explained)
      throw new TypeError("This compiler does not support cost reports");
    const object = inputs.instrument ? instrumentedRuntime : runtime;
    if (!object)
      throw new TypeError(
        "Instrumentation requires an instrumented runtime object",
      );
    const entry = inputs.entryPath;
    checkSource(inputs, entry);
    const root = inputs.sourceRoot!;
    sources[entry] = inputs.source!;
    const checkOnly = entryName === "check_project";
    const compile = entryName === "compile_project" || checkOnly;
    const sessionEntry =
      !explainCosts && compile && entries.compile_session
        ? ("compile_session" as const)
        : entryName === "inspect_project" && entries.inspect_session
          ? ("inspect_session" as const)
          : undefined;
    const workspace =
      sessionEntry ||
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
    // Reuse the index from the preceding successful build or check.
    // An inspection, a failed load or a parallel checkout starts with
    // a full transfer. The guest alone decides which files match.
    const current = ++generation;
    const previous =
      !explainCosts && compile && (!checkOnly || sessionEntry)
        ? lastIndex
        : undefined;
    lastIndex = undefined;
    // Lease the private module bytes from before post-link with the same machine.
    // An overlapping request cannot patch or publish this generation's copy.
    const canPatch =
      session &&
      entries.compile_delta &&
      sessionEntry === "compile_session" &&
      !checkOnly;
    // A check may queue edits against the same guest image. Keep its
    // private bytes available without pinning the last binary throughout
    // a check-only session. A later compile_delta must confirm a match.
    const pending =
      checkOnly && lastImage && !(lastImage instanceof WeakRef)
        ? new WeakRef(lastImage)
        : lastImage;
    const image = canPatch
      ? pending instanceof WeakRef
        ? pending.deref()
        : pending
      : undefined;
    lastImage = undefined;
    // Transfer a full index in bulk. Existing sessions usually need
    // only a handful of records from the changed files.
    const indexed =
      sessionEntry === "compile_session" &&
      !image &&
      !previous &&
      entries.compile_indexed;
    const invocation = sessionEntry
      ? {
          entryName: image
            ? ("compile_delta" as const)
            : indexed
              ? ("compile_indexed" as const)
              : sessionEntry,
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
    let raw: unknown;
    try {
      raw = session
        ? await session(invocation)
        : await runWasm({ ...invocation, wasm });
    } catch (error) {
      if (!(error instanceof DeniedDependency) || !entries.parse_file)
        throw error;
      const parse = createCompilerSession(wasm);
      throw await error.explain(
        inputs,
        sources,
        (file) =>
          parse({
            entryName: "parse_file",
            args: [file],
          }) as Promise<SelfHostedSyntax>,
      );
    }
    if (!compile) return raw;
    if (indexed) {
      const { changes, index } = raw as {
        changes: Changes;
        index: DeclarationIndex;
      };
      changes.project.declarations = unpackDeclarations(index);
      raw = changes;
    }
    if (checkOnly && !sessionEntry) {
      const inspected = raw as Checked;
      return { analysis: analysisOf(inspected, inspected.diagnostics) };
    }
    const explained = explainCosts
      ? (raw as { project: Project; costs: PerformanceCost[] })
      : undefined;
    const delta = image ? (raw as Delta) : undefined;
    const changes =
      delta?.changes ??
      (!explained && (sessionEntry || previous || workspace)
        ? (raw as Changes)
        : undefined);
    const project = explained?.project ?? changes?.project ?? (raw as Project);
    const { output, api } = project;
    let linked: LinkedImage | undefined;
    if (image && delta?.patched) {
      linked = image;
      if (delta.writes.length) {
        // A release may still be waiting for Binaryen, or using these
        // exact bytes as its cache key. Detach before the first write.
        linked = { bytes: image.shared ? image.bytes.slice() : image.bytes };
        for (const { offset, bytes } of delta.writes)
          linked.bytes.set(bytes, offset);
      }
      // Only the post-link step can borrow a private buffer. Callers
      // may mutate or transfer the result of a non-release compilation.
      output.wasm = release ? linked.bytes : linked.bytes.slice();
    } else if (canPatch && generation === current && output.success) {
      linked = { bytes: release ? output.wasm : output.wasm.slice() };
    }
    if (release && linked) linked.shared = true;
    const analysis = analysisOf(
      project,
      output.diagnostics,
      previous && changes ? { previous, changes } : undefined,
    );
    if (generation === current) lastImage = linked;
    if (
      incremental &&
      generation === current &&
      output.success &&
      // A parser splice cannot index the generated suffix after removal
      // of the last application. Keep the semantic session warm.
      !project.derived &&
      Object.keys(analysis.modules).length === project.sources.length
    ) {
      lastIndex = analysis.modules;
      if (checkOnly) lastImage = pending;
    }
    return { output, api, analysis, costs: explained?.costs, linked };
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
          expansions: result.expansions,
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
        const release = inputs.optimize && inputs.optimizeWasm !== false;
        const {
          output: result,
          api,
          analysis,
          costs,
          linked,
        } = (await project({
          entryName: "compile_project",
          explainCosts: options.explainCosts,
          release,
          inputs,
          sources,
        })) as Pick<Project, "output" | "api"> & {
          analysis: SelfHostedAnalysis;
          costs?: PerformanceCost[];
          linked?: CachedImage;
        };
        const { diagnostics } = result;
        if (!result.success) return { success: false, diagnostics, analysis };
        const { wasm, wasmText } = release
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
        // Post-link has its own cache keyed by all its input bytes. Only
        // an exact hit in the corresponding stage can reuse compiled code.
        const image = release ? postLinkCache?.last : linked;
        const previous = image?.module?.deref();
        const module =
          (previous && cloneModule(previous)) ??
          (await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>));
        const artifact = artifactFor(module);
        if (image) image.module = new WeakRef(module);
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

/** Once offered to post-link a generation stays read-only, even if a
 * following request asks for the original Wasm without post-link. */
type LinkedImage = CachedImage & { shared?: boolean };

type Graph = {
  sources: SourceFile[];
  api: { capabilities: PublicCapabilities; externals: string[] };
  declarations: Declaration[];
};
type Checked = Graph & {
  diagnostics: Diagnostic[];
  view: SelfHostedView;
  expansions?: string;
};
type Project = Graph & {
  derived?: boolean;
  output: { success: boolean; wasm: Uint8Array; diagnostics: Diagnostic[] };
};
type Changes = {
  project: Project;
  unchanged: string[];
  edits?: { file: string; prefix: number; suffix: number }[];
};
type Delta = {
  changes: Changes;
  patched: boolean;
  writes: { offset: number; bytes: Uint8Array }[];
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

async function disassemble(wasm: Uint8Array) {
  const { default: binaryen } = await import("binaryen");
  const module = binaryen.readBinary(wasm);
  try {
    return module.emitText();
  } finally {
    module.dispose();
  }
}
