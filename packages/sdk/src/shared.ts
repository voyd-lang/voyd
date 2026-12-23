import {
  compile,
  type Artifact,
  type CompileOptions as CompilerOptions,
  type CompileResult as CompilerResult,
  type Diagnostic,
} from "@voyd-lang/compiler";
import {
  externalContracts,
  measureWasm,
  runManaged,
  runWasm,
  type RunOptions,
} from "@voyd-lang/js-host";
import type { Operation } from "@voyd-lang/lib/abi.js";
import { runTests, type TestRunOptions, type TestRunSummary } from "./tests.js";
import { SourceError, type SourceLoader } from "./sources.js";

export type { Analysis, Artifact, Diagnostic, Span } from "@voyd-lang/compiler";
export type { EffectHandler, RunOptions } from "@voyd-lang/js-host";
export { VoydPanic } from "@voyd-lang/js-host";
export type { Operation, Metrics } from "@voyd-lang/lib/abi.js";
export type * from "./tests.js";

export type OptimizationLevel = "none" | "release";
export type ModuleRoots = {
  src?: string;
  std?: string;
  pkg?: string;
  pkgDirs?: string[];
};
export type CompileOptions = Pick<
  CompilerOptions,
  "source" | "packages" | "optimize" | "includeTests" | "testScope" | "emitWasmText" | "instrument"
> & {
  entryPath?: string;
  /** In-memory files keyed by paths relative to the source root. */
  files?: Record<string, string>;
  roots?: ModuleRoots;
  pkgDirs?: string[];
  /** Takes precedence over optimize when supplied. */
  optimizationLevel?: OptimizationLevel;
};
export type CreateSdkOptions = { compilerCache?: "memory" | "none" };
export type CompileSuccessResult = Extract<CompilerResult, { success: true }> & {
  tests: Artifact["tests"];
  effects: EffectsInfo;
  external: { functions: ReturnType<typeof externalContracts> };
  run<T = unknown>(options: RunOptions): Promise<T>;
  runManaged(options: RunOptions): ReturnType<typeof runManaged>;
  measure(options: RunOptions): ReturnType<typeof measureWasm>;
  runTests(options?: TestRunOptions): Promise<TestRunSummary>;
};
export type CompileFailureResult = Extract<CompilerResult, { success: false }>;
export type CompileResult = CompileSuccessResult | CompileFailureResult;
export type VoydSdk = {
  compile(options: CompileOptions): Promise<CompileResult>;
  run<T = unknown>(options: RunOptions & { wasm: Uint8Array | WebAssembly.Module }): Promise<T>;
};

export const createCore = (load: SourceLoader, options: CreateSdkOptions): VoydSdk => {
  // Only parsed modules are reusable. Every invocation resolves its current
  // dependency graph and checks the requested mode before generating Wasm.
  const parseCache: CompilerOptions["parseCache"] =
    options.compilerCache === "none" ? undefined : new Map();
  return {
    async compile(request) {
      try {
        const inputs = load(request);
        const result = compile({ ...inputs, parseCache });
        return result.success ? executable(result) : result;
      } catch (error) {
        if (error instanceof SourceError) return failure(error);
        throw error;
      }
    },
    run: <T>(request: Parameters<typeof runWasm>[0]) => runWasm(request) as Promise<T>,
  };
};

const failure = (error: SourceError): CompileFailureResult => {
  const diagnostics: Diagnostic[] = [{
    code: "resolve",
    phase: "resolve",
    severity: "error",
    message: error.message,
    span: { file: error.file, start: 0, end: 0 },
  }];
  return {
    success: false,
    diagnostics,
    analysis: { diagnostics, modules: {}, references: [], definitions: [] },
  };
};

const executable = (result: Extract<CompilerResult, { success: true }>): CompileSuccessResult => {
  const { artifact, wasm } = result;
  // Share compiled instructions across invocations. Each host gets a fresh
  // instance, including each native test in the same compilation.
  let module: WebAssembly.Module | undefined;
  const code = () => module ??= new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>);
  const run = async <T>(options: RunOptions): Promise<T> =>
    await runWasm({ ...options, wasm: code() }) as T;
  return {
    ...result,
    tests: artifact.tests,
    effects: describeEffects(artifact),
    get external() {
      return { functions: externalContracts(artifact) };
    },
    run,
    runManaged: (options) => runManaged({ ...options, wasm: code() }),
    measure: (options) => measureWasm({ ...options, wasm: code() }),
    runTests: (options) => runTests(artifact.tests, run, options),
  };
};

export type EffectsInfo = {
  table: { ops: Operation[] };
  findUniqueOpByLabelSuffix(label: string): Operation;
};

const describeEffects = (artifact: Artifact): EffectsInfo => {
  const operations = new Map<string, Operation>();
  for (const { operation } of artifact.sites) {
    if (operation && !operation.external) operations.set(operation.id, operation);
  }
  const ops = [...operations.values()];
  return {
    table: { ops },
    findUniqueOpByLabelSuffix(label) {
      const matches = ops.filter((op) => op.label.endsWith(label));
      if (matches.length !== 1) {
        throw new Error(`Expected one operation matching ${label}, found ${matches.length}`);
      }
      return matches[0]!;
    },
  };
};

export { restrictVoydPackageAdapter } from "@voyd-lang/package-adapter";
export type { VoydPackageAdapter } from "@voyd-lang/package-adapter";
