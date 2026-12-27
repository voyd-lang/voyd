import {
  inspectArtifact,
  isExecutionLimit,
  measureWasm,
  readArtifact,
  resolvePolicy,
  runManaged,
  type Inspection,
  type InspectOptions,
  type InvocationOptions,
  type ManagedRun,
  type ResolvedPolicy,
  type SandboxOptions,
  type WasmRunOptions,
} from "@voyd-lang/js-host";
import type { Metrics } from "@voyd-lang/lib/abi.js";
import type { CompileSuccessResult } from "./shared.js";
import { runTests, type TestRunOptions, type TestRunSummary } from "./tests.js";

export type Executable =
  | Pick<CompileSuccessResult, "module">
  | Uint8Array
  | WebAssembly.Module;
export type SandboxTestOptions = Pick<
  TestRunOptions,
  "filter" | "reporter" | "signal" | "onDetachedFailure"
>;
export type Sandbox = {
  run<T = unknown>(program: Executable, options: InvocationOptions): Promise<T>;
  runManaged(program: Executable, options: InvocationOptions): ManagedRun;
  measure(
    program: Executable,
    options: InvocationOptions,
  ): Promise<Metrics & { value: unknown }>;
  runTests(
    program: Executable,
    options?: SandboxTestOptions,
  ): Promise<TestRunSummary>;
  inspect(program: Executable, options?: InspectOptions): Promise<Inspection>;
};

export type RunIsolated = (
  run: WasmRunOptions & { policy: ResolvedPolicy },
  measure: boolean,
) => ManagedRun;

export function createSandbox(
  options: SandboxOptions,
  isolate: RunIsolated,
): Sandbox {
  validateOptions(options, authority);
  return bindPolicy({ ...options }, isolate);
}

export function direct(
  options: SandboxOptions,
  isolate: RunIsolated,
  kind: "entry" | "wasm" | "test" = "entry",
) {
  const fields =
    kind === "test"
      ? testOptions
      : kind === "wasm"
        ? [...entry, "wasm"]
        : entry;
  validateOptions(options, [...authority, ...fields]);
  return bindPolicy(options, isolate);
}

function bindPolicy(options: SandboxOptions, isolate: RunIsolated): Sandbox {
  const policy = resolvePolicy(options);
  const isolated = requiresWorker(options);
  const start = (program: Executable, call: InvocationOptions) => {
    validateOptions(call, entry);
    const request = { ...invocation(call), wasm: wasmOf(program), policy };
    return isolated ? isolate(request, false) : runManaged(request);
  };
  return Object.freeze<Sandbox>({
    runManaged: start,
    async run<T>(program: Executable, call: InvocationOptions) {
      return start(program, call).outcome as Promise<T>;
    },
    async measure(program, call) {
      validateOptions(call, entry);
      const request = { ...invocation(call), wasm: wasmOf(program), policy };
      return isolated
        ? (isolate(request, true).outcome as ReturnType<typeof measureWasm>)
        : measureWasm(request);
    },
    async runTests(program, tests = {}) {
      validateOptions(tests, testOptions);
      const { filter, reporter, signal, onDetachedFailure } = tests;
      const module = await moduleOf(program);
      return runTests(
        readArtifact(module).tests,
        (call) => start(module, call).outcome,
        { filter, reporter, signal, onDetachedFailure },
      );
    },
    async inspect(program, selection) {
      return inspectArtifact(readArtifact(await moduleOf(program)), selection, {
        run: policy,
      });
    },
  });
}

function requiresWorker(options: SandboxOptions) {
  if (options.isolation !== undefined && options.isolation !== "worker")
    throw new TypeError("Unknown execution isolation mode");
  return (
    options.isolation === "worker" || options.limits?.timeoutMs !== undefined
  );
}

const authority = ["grants", "limits", "isolation"];
const lifecycle = ["signal", "onDetachedFailure"];
const entry = [...lifecycle, "entryName", "args", "argsFormat"];
const testOptions = [...lifecycle, "filter", "reporter"];

export function validateServerOptions(options: object, startup: boolean) {
  validateOptions(options, [
    ...authority,
    ...lifecycle,
    ...(startup ? ["args", "argsFormat"] : []),
  ]);
}

function validateOptions(options: object, allowed: readonly string[]) {
  for (const field of Object.keys(options)) {
    if (allowed.includes(field)) continue;
    if (authority.includes(field))
      throw new TypeError(`Cannot supply ${field} to a fixed sandbox`);
    if (isExecutionLimit(field))
      throw new TypeError(
        "Set limits." + field + " on the sandbox or direct run",
      );
    throw new TypeError("Unsupported SDK option " + field);
  }
}

/** Whitelist invocation data even when a JavaScript caller supplies additional
 * properties. Neither a program object nor an argument bag owns authority. */
export const invocation = ({
  entryName,
  args,
  argsFormat,
  signal,
  onDetachedFailure,
}: InvocationOptions): InvocationOptions => ({
  entryName,
  args,
  argsFormat,
  signal,
  onDetachedFailure,
});

// Never invoke a caller-provided program.run() with sandbox credentials.
export const wasmOf = (program: Executable) =>
  program instanceof WebAssembly.Module || program instanceof Uint8Array
    ? program
    : program.module;

async function moduleOf(program: Executable) {
  const wasm = wasmOf(program);
  return wasm instanceof WebAssembly.Module
    ? wasm
    : WebAssembly.compile(Uint8Array.from(wasm));
}
