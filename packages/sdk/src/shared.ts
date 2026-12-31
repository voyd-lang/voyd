import type { Artifact } from "@voyd-lang/lib/abi.js";
import type { Diagnostic } from "./diagnostics.js";
import type {
  SelfHostedAnalysis as Analysis,
  PerformanceCost,
} from "./selfhost/types.js";
import {
  type externalContracts,
  type ManagedRun,
  type Metrics,
  type SandboxOptions,
  type Inspection,
  type InspectOptions,
  type RunOptions,
} from "@voyd-lang/js-host";
import { type TestRunOptions, type TestRunSummary } from "./tests.js";
import { type Executable, type Sandbox } from "./sandbox.js";
export type { Sandbox, Executable, SandboxTestOptions } from "./sandbox.js";
import type { CapabilityDeclaration } from "./bindings.js";
export type { CapabilityDeclaration, Analysis, Artifact };
export type { Diagnostic, Span, SourceFile } from "./diagnostics.js";
export type * from "./selfhost/types.js";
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
/** Return a reason to reject an existing source, or undefined to allow it.
 * Disk aliases are checked under both the requested and real file names.
 * Module and package identify the requested dependency. The initial
 * entry check has no module or package. */
export type SourcePolicy = (source: {
  file: string;
  /** Application source directory in the same path space as file. */
  sourceRoot: string;
  module?: string;
  packageName?: string;
}) => string | undefined;
export type CompileOptions = {
  source?: string;
  sourcePolicy?: SourcePolicy;
  packages?: Record<string, string>;
  optimize?: boolean;
  includeTests?: boolean;
  testScope?: "entry" | "all";
  emitWasmText?: boolean;
  instrument?: boolean;
  explainCosts?: boolean;
  entryPath?: string;
  /** In-memory files keyed by paths relative to the source root. */
  files?: Record<string, string>;
  roots?: ModuleRoots;
  pkgDirs?: string[];
  /** Takes precedence over optimize when supplied. */
  optimizationLevel?: OptimizationLevel;
};
export type CreateSdkOptions = { compilerCache?: "memory" | "none" };
export type CompileSuccessResult<A = Analysis> = {
  success: true;
  wasm: Uint8Array;
  wasmText?: string;
  artifact: Artifact;
  diagnostics: Diagnostic[];
  costs?: PerformanceCost[];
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
export type CompileFailureResult<A = Analysis> = {
  success: false;
  diagnostics: Diagnostic[];
  analysis: A;
};
export type CompileResult<A = Analysis> =
  | CompileSuccessResult<A>
  | CompileFailureResult<A>;
type Compiler = ReturnType<
  typeof import("./selfhost-core.js").createSelfHostedCore
>;
export type VoydSdk<A = Analysis> = Pick<
  Compiler,
  | "check"
  | "analyze"
  | "parse"
  | "document"
  | "parseCacheStats"
  | "semanticCacheStats"
> &
  RuntimeHost & {
    compile(options: CompileOptions): Promise<CompileResult<A>>;
  };
export type RuntimeHost = {
  sandbox(options?: SandboxOptions): Sandbox;
  inspect(program: Executable, options?: InspectOptions): Promise<Inspection>;
  run<T = unknown>(
    options: RunOptions & { wasm: Uint8Array | WebAssembly.Module },
  ): Promise<T>;
};

export { restrictVoydPackageAdapter } from "@voyd-lang/package-adapter";
export type { VoydPackageAdapter } from "@voyd-lang/package-adapter";
