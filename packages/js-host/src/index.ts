import { resolvePolicy } from "./grants/policy.js";
export {
  assertHttpLimits,
  isExecutionLimit,
  type HttpExecutionLimits,
  resolvePolicy,
  type ResolvedPolicy,
  type ApprovedExternal,
  type OperationTable,
} from "./grants/policy.js";
export { approvals as approvedCapabilities } from "./grants/adapters.js";
export { operationContract } from "./grants/contracts.js";
export * from "./grants/index.js";
import { compilerModule } from "@voyd-lang/lib/compiler-assets.js";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import type { Artifact, Metrics } from "./contract.js";
import { fromHost, prepareJsonDecoder, toHost } from "./data.js";
import { located } from "./runtime/errors.js";
import { Invocation, Machine } from "./runtime/machine.js";
import { NativeAdapters } from "./runtime/native.js";
import type { ManagedRun, WasmRunOptions } from "./runtime/options.js";
import { checkCancelled } from "./runtime/cancellation.js";
import { Task, TaskGroup } from "./runtime/task.js";

export { RequestLifetime, type RequestScope } from "./request-scope.js";
export type {
  ArraySlot,
  Artifact,
  Closure,
  Context,
  Metrics,
  Place,
  PreparedCallback,
  RequestCallback,
  Primitive,
  Primitives,
  ScalarCallback,
  ScalarSlot,
  Site,
  Span,
} from "./contract.js";
export type {
  EffectHandler,
  EffectControl,
  ManagedRun,
  InvocationOptions,
  LifecycleOptions,
  RequestGrants,
  RunOptions,
  RunStats,
  WasmRunOptions,
} from "./runtime/options.js";
export {
  VoydExit,
  ExecutionLimitError,
  CancelledRunError,
  UnhandledCapabilityError,
  VoydPanic,
} from "./runtime/errors.js";
export {
  createDeterministicRuntime,
  type DeterministicRuntime,
  type DeterministicRuntimeOptions,
} from "./runtime/deterministic.js";
export { systemClock, type Clock as RuntimeClock } from "./runtime/clock.js";
export { VoydDataError, encodeJson } from "./data.js";
export { externalContracts } from "./runtime/external.js";

export async function runWasm(options: WasmRunOptions): Promise<unknown> {
  return runManaged(options).outcome;
}

function prepare(options: WasmRunOptions) {
  const policy = options.policy ?? resolvePolicy(options);
  if (options.isolation !== undefined)
    throw new TypeError("Worker isolation requires the SDK");
  if (policy.limits.timeoutMs !== undefined)
    throw new TypeError("A hard timeout requires an isolated SDK worker");
  return { ...options, policy };
}

export function runManaged(request: WasmRunOptions): ManagedRun {
  const options = prepare(request);
  const group = new TaskGroup(options);
  return {
    outcome: group.run(async (task) =>
      execute(options, task, await instantiate(options.wasm, task.signal)),
    ),
    cancel: (reason) => group.cancel(reason),
    stats: () => group.stats(),
    detachedFailures: group.failures,
  };
}

/** A trusted compiler may retain analysis across calls. Lease its instance
 * exclusively, with fresh tasks and grants for every project. Concurrent
 * requests use independent instances. Only the latest successful run can
 * return its instance to the session. Never reuse a trapped machine. */
export function createCompilerSession(input: WebAssembly.Module) {
  const wasm = compilerModule(input);
  let idle: Machine | undefined;
  let latest = 0;
  return async (
    request: Pick<WasmRunOptions, "args" | "grants"> & {
      entryName:
        | "compile_project"
        | "compile_session"
        | "inspect_session"
        | "semantic_cache_stats"
        | "compile_explained"
        | "compile_workspace"
        | "compile_changes"
        | "compile_edits"
        | "inspect_project"
        | "document_project"
        | "parse_file"
        | "parse_cache_stats";
    },
  ) => {
    // A stats query must never displace a running compilation or create a
    // second, empty cache. Earlier bootstrap stages lack this export.
    if (
      (request.entryName === "parse_cache_stats" ||
        request.entryName === "semantic_cache_stats") &&
      !idle?.artifact.exports[request.entryName]
    )
      return;
    const options = prepare({ ...request, wasm });
    const group = new TaskGroup(options);
    const generation = ++latest;
    const previous = idle;
    idle = undefined;
    const machine = previous ?? (await instantiate(wasm, group.signal));
    const result = await group.run((task) => execute(options, task, machine));
    if (latest === generation) idle = machine;
    return result;
  };
}

/** Only for the trusted editor module. Its sole host operation reads a
 * batch of sources on the current turn. No task, grant or failed machine
 * can escape an analysis. General-purpose programs use runManaged. */
export function createAnalysisSession(wasm: WebAssembly.Module) {
  if (WebAssembly.Module.imports(wasm).length)
    throw new TypeError("The analyzer must have no Wasm imports");
  const artifact = readArtifact(wasm);
  for (const entry of [
    "analyze_project",
    "parse_file",
    "init_library",
    "semantic_cache_stats",
    "parse_cache_stats",
  ])
    if (!Object.hasOwn(artifact.exports, entry))
      throw new TypeError("Missing analyzer entry " + entry);
  const machine = new Machine(artifact, new WebAssembly.Instance(wasm).exports);
  let active = false;
  let failed = false;
  return (
    request: Pick<WasmRunOptions, "args" | "grants"> & {
      entryName:
        | "analyze_project"
        | "parse_file"
        | "init_library"
        | "parse_cache_stats"
        | "semantic_cache_stats";
    },
  ) => {
    if (active || failed)
      throw new Error("The analysis instance is unavailable");
    const options = prepare({ ...request, wasm });
    const group = new TaskGroup(options);
    const task = new Task(group, group.cancellation, true);
    active = true;
    try {
      const { ctx, signature, raw } = invoke(options, task, machine);
      if (raw instanceof Promise || group.spawnedTasks) {
        group.cancel();
        if (raw instanceof Promise) void raw.catch(() => {});
        throw new TypeError("Analysis requires synchronous source reads");
      }
      return machine.bridge.result(ctx, raw, signature);
    } catch (error) {
      failed = true;
      throw located(error, artifact.exports[request.entryName]!.span);
    } finally {
      active = false;
    }
  };
}

export async function measureWasm(
  request: WasmRunOptions,
): Promise<Metrics & { value: unknown }> {
  const options = prepare(request);
  const group = new TaskGroup(options);
  const machine = await instantiate(options.wasm, group.signal);
  if (!machine.artifact.instrument)
    throw new Error("Expected instrumented Voyd module");
  const value = await group.run((task) => execute(options, task, machine));
  if (machine.metric("liveFrames") !== 0)
    throw new Error("Unbalanced Voyd frame counters on return");
  const { metrics } = machine;
  if (!metrics.peakLiveFrames)
    throw new Error("Missing live frame observations");
  return { ...metrics, value };
}

// A module can run many times. Only its immutable metadata is reusable.
const artifacts = new WeakMap<WebAssembly.Module, Artifact>();

export function readArtifact(module: WebAssembly.Module): Artifact {
  const cached = artifacts.get(module);
  if (cached) return cached;
  const sections = WebAssembly.Module.customSections(module, ABI_SECTION);
  if (sections.length !== 1)
    throw new WebAssembly.LinkError(
      `Expected one ${ABI_SECTION} metadata section`,
    );
  const artifact = decodeArtifact(sections[0]);
  artifacts.set(module, artifact);
  return artifact;
}

function decodeArtifact(section: ArrayBuffer): Artifact {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(section);
    const data: unknown = JSON.parse(text);
    if (!hasHeader(data)) throw new TypeError("Invalid Voyd artifact header");
    // A reviver visits every number and string in the source map. JSON
    // cannot contain cycles, so a stack of just the containers suffices.
    const pending: object[] = [data];
    while (pending.length) {
      const item = pending.pop()!;
      Object.freeze(item);
      for (const child of Array.isArray(item) ? item : Object.values(item)) {
        if (typeof child === "object" && child !== null) pending.push(child);
      }
    }
    return data;
  } catch (cause) {
    const error = new WebAssembly.LinkError(
      `Malformed ${ABI_SECTION} metadata`,
    );
    error.cause = cause;
    throw error;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function hasHeader(data: unknown): data is Artifact {
  if (!record(data)) return false;
  const { strings, sites, types, functions, exports, tests, instrument } = data;
  return (
    Array.isArray(strings) &&
    strings[0] === "" &&
    strings.every((token) => typeof token === "string") &&
    Array.isArray(sites) &&
    sites.every(
      (site) =>
        record(site) && typeof site.op === "string" && site.op.length > 0,
    ) &&
    record(types) &&
    record(functions) &&
    record(exports) &&
    Array.isArray(tests) &&
    typeof instrument === "boolean"
  );
}

async function instantiate(wasm: WasmRunOptions["wasm"], signal: AbortSignal) {
  const module =
    wasm instanceof WebAssembly.Module
      ? wasm
      : await WebAssembly.compile(Uint8Array.from(wasm));
  checkCancelled(signal);
  const artifact = readArtifact(module);
  const bindings = NativeAdapters.link(module);
  const { exports } = new WebAssembly.Instance(module, bindings?.imports);
  return new Machine(artifact, exports, bindings);
}

async function execute(options: WasmRunOptions, task: Task, machine: Machine) {
  const { ctx, signature, raw } = invoke(options, task, machine);
  try {
    return machine.bridge.result(ctx, await raw, signature);
  } catch (error) {
    throw located(error, signature.span);
  }
}

function invoke(options: WasmRunOptions, task: Task, machine: Machine) {
  const { entryName, args = [] } = options;
  checkCancelled(task.signal);
  const { artifact } = machine;
  if (!Object.hasOwn(artifact.exports, entryName)) {
    throw new TypeError(`No public Voyd entry named ${entryName}`);
  }
  const signature = artifact.exports[entryName];
  const ctx = new Invocation(machine, {
    task,
    grants: options,
    sync: false,
    end(value): never {
      const raw = fromHost(ctx, signature.result, value);
      return task.group.end(toHost(ctx, signature.result, raw));
    },
  });
  try {
    if (args.length !== signature.params.length) {
      throw new TypeError(
        `${entryName} expected ${signature.params.length} arguments, got ${args.length}`,
      );
    }
    const inputs = signature.params.map((type, i) =>
      options.argsFormat === "json"
        ? prepareJsonDecoder(ctx, type)(args[i])
        : fromHost(ctx, type, args[i]),
    );
    return { ctx, signature, raw: ctx.execute(entryName, signature, inputs) };
  } catch (error) {
    throw located(error, signature.span);
  }
}
export {
  inspectArtifact,
  type HostRequest,
  type InspectOptions,
  type Inspection,
  type ScopeInspection,
  type InspectionPolicy,
  type MissingGrant,
} from "./grants/inspect.js";
