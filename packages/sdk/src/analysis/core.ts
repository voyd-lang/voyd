import { createAnalysisSession as createGuest } from "@voyd-lang/js-host";
import type { Diagnostic, SourceFile, Span } from "../diagnostics.js";
import type { SelfHostedSyntax } from "../selfhost/types.js";
import type { CompileOptions, CreateSdkOptions } from "../shared.js";
import { reader, workspaceFiles } from "../project-sources.js";
import { checkSource } from "../source-policy.js";
import {
  SourceError,
  useParseCache,
  type SourceInputs,
  type SourceLoader,
} from "../sources.js";
import {
  indexProject,
  missingSource,
  type Projection,
} from "./index-project.js";
import type { Analysis } from "./model.js";
import type { Index } from "./wire.js";

export type * from "./model.js";
export type { Diagnostic, SourceFile, Span, SelfHostedSyntax };
export type AnalysisOptions = CompileOptions & {
  /** An optional name token just after . or ?. at which to inspect the receiver. */
  memberAt?: Pick<Span, "file" | "start">;
  /** A synchronous overlay can supply its own normalized source paths. */
  readFile?: (file: string) => string | undefined;
  resolvePackage?: (name: string) => string | undefined;
  sourceRoot?: string;
};
export type AnalysisSession = ReturnType<
  ReturnType<typeof analysisEngine>["createAnalysisSession"]
>;

/** Every session owns its instance and last successful editor index.
 * Only the verified library and immutable code are shared by the engine. */
export function analysisEngine(module: WebAssembly.Module, load: SourceLoader) {
  const bundledSources = library(module);
  const files = Object.entries(bundledSources).map(([file, source]) => ({
    file,
    source,
  }));
  function initialize() {
    const run = createGuest(module);
    run({ entryName: "init_library", args: [files] });
    return run;
  }
  function createAnalysisSession(options: CreateSdkOptions = {}) {
    const cache = useParseCache(options);
    let idle: ReturnType<typeof initialize> | undefined;
    let last: Projection | undefined;
    let generation = 0;
    function analyze(options: AnalysisOptions): Analysis {
      const current = ++generation;
      const previous = last;
      const run = idle ?? initialize();
      last = undefined;
      idle = undefined;
      try {
        const inputs = options.readFile ? overlay(options) : load(options);
        const entry = inputs.entryPath;
        checkSource(inputs, entry);
        const source = inputs.source!;
        const sources: Record<string, string> = Object.create(null);
        sources[entry] = source;
        const workspace = workspaceFiles(inputs);
        const start = options.memberAt?.start ?? -1;
        const raw = run({
          entryName: "analyze_project",
          args: [
            {
              entry,
              root: inputs.sourceRoot,
              files: workspace ?? [{ file: entry, source }],
              packages: [],
              include_tests: inputs.includeTests ?? false,
              optimize: false,
            },
            {
              workspace: !!workspace,
              all_tests: inputs.testScope === "all",
              changes: !!previous,
              member: { file: options.memberAt?.file ?? "", start, end: start },
            },
          ],
          grants: [reader(inputs, sources)],
        }) as Index;
        const result = indexProject(raw, previous);
        if (cache && current === generation) {
          idle = run;
          // Keep the same base as the guest. Older analyzers without
          // retained file lists discard their cache on errors.
          if (result.analysis.diagnostics.some((d) => d.severity === "error"))
            last = raw.retained === undefined ? undefined : previous;
          else last = result;
        }
        return result.analysis;
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        return missingSource(error.diagnostic);
      }
    }
    function parse(input: SourceFile): SelfHostedSyntax {
      const run = idle ?? initialize();
      idle = undefined;
      const result = run({
        entryName: "parse_file",
        args: [input],
      }) as SelfHostedSyntax;
      if (cache) idle = run;
      const error = result.diagnostics.find((d) => d.severity === "error");
      if (error) throw new ParseError(error);
      return result;
    }
    return {
      analyze,
      parse,
      stats() {
        if (!idle) return;
        const counts = idle({ entryName: "semantic_cache_stats" }) as {
          checked_bodies: number;
          reused_bodies: number;
          reused_signatures: number;
        };
        const parsed = idle({ entryName: "parse_cache_stats" }) as {
          parsed: number;
          reused: number;
        };
        return {
          parsed: parsed.parsed,
          reused: parsed.reused,
          checkedBodies: counts.checked_bodies,
          reusedBodies: counts.reused_bodies,
          reusedSignatures: counts.reused_signatures,
        };
      },
      clear() {
        generation++;
        idle = undefined;
        last = undefined;
      },
    };
  }
  const parser = createAnalysisSession();
  return {
    bundledSources,
    createAnalysisSession,
    parse: parser.parse,
    analyze: (options: AnalysisOptions) =>
      createAnalysisSession({ compilerCache: "none" }).analyze(options),
  };
}

export class ParseError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
  }
}

function library(module: WebAssembly.Module): Readonly<Record<string, string>> {
  const sections = WebAssembly.Module.customSections(module, "voyd.library");
  if (sections.length !== 1)
    throw new TypeError("Expected one bundled analyzer library");
  const words = new TextDecoder("utf-8", { fatal: true })
    .decode(sections[0])
    .split("\0");
  const result: Record<string, string> = Object.create(null);
  for (let i = 0; i < words.length; i += 2) {
    const name = words[i]!;
    if (!name || Object.hasOwn(result, name) || i + 1 === words.length)
      throw new TypeError("Invalid analyzer library");
    result[name] = words[i + 1]!;
  }
  return Object.freeze(result);
}

function overlay(options: AnalysisOptions): SourceInputs {
  const { entryPath, sourceRoot, readFile } = options;
  if (!entryPath || !sourceRoot)
    throw new TypeError("A source reader requires entryPath and sourceRoot");
  const source = options.source ?? readFile?.(entryPath);
  if (source === undefined)
    throw new SourceError(entryPath, "No entry file at " + entryPath);
  return { ...options, entryPath, sourceRoot, source };
}
