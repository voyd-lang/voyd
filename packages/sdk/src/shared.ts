import type {
  Analysis,
  Artifact,
  CompileOptions as CompilerOptions,
  CompileResult as CompilerResult,
} from "@voyd-lang/compiler";
import {
  externalContracts,
  type ManagedRun,
  type Metrics,
  type SandboxOptions,
  type Inspection,
  type InspectOptions,
  type RunOptions,
} from "@voyd-lang/js-host";
import { type TestRunOptions, type TestRunSummary } from "./tests.js";
import { type Executable, type RunIsolated, type Sandbox } from "./sandbox.js";
export type { Sandbox, Executable, SandboxTestOptions } from "./sandbox.js";
import { host, program } from "./program.js";
import { SourceError, type SourceLoader } from "./sources.js";
import {
  capabilityDeclarations,
  publicExternals,
  type CapabilityDeclaration,
} from "./bindings.js";
export type { CapabilityDeclaration } from "./bindings.js";

export type { Analysis, Artifact, Diagnostic, Span } from "@voyd-lang/compiler";
export type { EffectHandler, RunOptions } from "@voyd-lang/js-host";
export { VoydPanic } from "@voyd-lang/js-host";
export type { Operation, Metrics } from "@voyd-lang/lib/abi.js";
export type {
  TestCase,
  TestEvent,
  TestReporter,
  TestResult,
  TestRunOptions,
  TestRunSummary,
} from "./tests.js";

/** "voyd" stops after language-specific lowering and linking.
 * "release" also runs Binaryen over the linked module. */
export type OptimizationLevel = "none" | "voyd" | "release";
export type ModuleRoots = {
  src?: string;
  std?: string;
  pkgDirs?: string[];
};
export type CompileOptions = Pick<
  CompilerOptions,
  | "source"
  | "packages"
  | "optimize"
  | "includeTests"
  | "testScope"
  | "emitWasmText"
  | "instrument"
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
export type CompileSuccessResult<A = Analysis> = Omit<
  Extract<CompilerResult, { success: true }>,
  "analysis"
> & {
  analysis: A;
  tests: Artifact["tests"];
  /** Compiled instructions shared across fresh instances. */
  readonly module: WebAssembly.Module;
  /** Public, concrete host contracts for generation, including unused members. */
  readonly capabilities: CapabilityDeclaration[];
  external: {
    /** Every external site, including private calls and dependencies. */
    functions: ReturnType<typeof externalContracts>;
    /** Only the interfaces exported by this package. */
    declarations: ReturnType<typeof externalContracts>;
  };
  run<T = unknown>(options: RunOptions): Promise<T>;
  runManaged(options: RunOptions): ManagedRun;
  inspect(options?: InspectOptions): Inspection;
  measure(options: RunOptions): Promise<Metrics & { value: unknown }>;
  runTests(options?: TestRunOptions): Promise<TestRunSummary>;
};
export type CompileFailureResult<A = Analysis> = Omit<
  Extract<CompilerResult, { success: false }>,
  "analysis"
> & { analysis: A };
export type CompileResult<A = Analysis> =
  | CompileSuccessResult<A>
  | CompileFailureResult<A>;
export type VoydSdk<A = Analysis> = {
  sandbox(options?: SandboxOptions): Sandbox;
  inspect(program: Executable, options?: InspectOptions): Promise<Inspection>;
  compile(options: CompileOptions): Promise<CompileResult<A>>;
  run<T = unknown>(
    options: RunOptions & { wasm: Uint8Array | WebAssembly.Module },
  ): Promise<T>;
};

export const createCore = (
  load: SourceLoader,
  options: CreateSdkOptions,
  isolate: RunIsolated,
): VoydSdk => {
  if (
    options.compilerCache !== undefined &&
    !["memory", "none"].includes(options.compilerCache)
  ) {
    throw new TypeError(
      `Invalid compiler cache policy ${options.compilerCache}`,
    );
  }
  // Keep the parsed modules of the last reachable graph. Rebuild all resolved
  // types and code on every invocation, including after a private body edit.
  const parseCache: CompilerOptions["parseCache"] =
    options.compilerCache === "none" ? undefined : new Map();
  return {
    ...host(isolate),
    async compile(request) {
      try {
        const inputs = load(request);
        const { compile } = await import("@voyd-lang/compiler");
        const result = compile({ ...inputs, parseCache });
        if (parseCache) {
          for (const [file, { module }] of parseCache) {
            if (Object.hasOwn(result.analysis.modules, file))
              freezeSyntax(module);
            else parseCache.delete(file);
          }
        }
        return result.success ? executable(result, isolate) : result;
      } catch (error) {
        if (error instanceof SourceError) return failure(error);
        throw error;
      }
    },
  };
};

// The public analysis and the parser cache share syntax. Client code should
// never be able to mutate the following build through an earlier result.
const freezeSyntax = (value: unknown): void => {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  Object.values(value).forEach(freezeSyntax);
};

const failure = (error: SourceError): CompileFailureResult => {
  const diagnostics = [error.diagnostic];
  return {
    success: false,
    diagnostics,
    analysis: { diagnostics, modules: {}, references: [], definitions: [] },
  };
};

const executable = async (
  result: Extract<CompilerResult, { success: true }>,
  isolate: RunIsolated,
): Promise<CompileSuccessResult> => {
  const { artifact, wasm } = result;
  const module = await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>);
  return {
    ...result,
    tests: artifact.tests,
    ...program(module, isolate),
    get capabilities() {
      return capabilityDeclarations(result);
    },
    get external() {
      const functions = externalContracts(artifact);
      return {
        functions,
        declarations: publicExternals(result.analysis, functions),
      };
    },
  };
};

export { restrictVoydPackageAdapter } from "@voyd-lang/package-adapter";
export type { VoydPackageAdapter } from "@voyd-lang/package-adapter";
