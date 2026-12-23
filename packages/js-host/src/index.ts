import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import type { Artifact, Metrics } from "./contract.js";
import { fromHost, prepareJsonDecoder, toHost } from "./data.js";
import { located } from "./runtime/errors.js";
import { createImports } from "./runtime/imports.js";
import { createMetrics, Invocation, Machine } from "./runtime/machine.js";
import type { ManagedRun, WasmRunOptions } from "./runtime/options.js";
import { checkCancelled, type Task, TaskGroup } from "./runtime/task.js";

export type {
  Artifact,
  Closure,
  Context,
  Metrics,
  Place,
  Primitive,
  Primitives,
  Site,
  Span,
} from "./contract.js";
export type {
  EffectHandler,
  EffectControl,
  ManagedRun,
  RequestGrants,
  RunOptions,
  RunStats,
  WasmRunOptions,
} from "./runtime/options.js";
export {
  CancelledRunError,
  UnhandledCapabilityError,
  VoydPanic,
} from "./runtime/errors.js";
export {
  createDeterministicRuntime,
  type DeterministicRuntime,
  type DeterministicRuntimeOptions,
} from "./runtime/deterministic.js";
export { systemClock, type Clock } from "./runtime/clock.js";
export { VoydDataError, encodeJson } from "./data.js";
export { externalContracts } from "./runtime/external.js";

export function runWasm(options: WasmRunOptions): Promise<unknown> {
  return runManaged(options).outcome;
}

export function runManaged(options: WasmRunOptions): ManagedRun {
  const group = new TaskGroup(options);
  return {
    outcome: group.run((task) => execute(options, task)),
    cancel: (reason) => group.cancel(reason),
    stats: () => ({ ...group.stats }),
    detachedFailures: group.failures,
  };
}

export async function measureWasm(
  options: WasmRunOptions,
): Promise<Metrics & { value: unknown }> {
  const group = new TaskGroup(options);
  const metrics = createMetrics();
  const value = await group.run((task) => execute(options, task, metrics));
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
  const artifact = JSON.parse(
    new TextDecoder().decode(sections[0]),
    (_key, value) =>
      typeof value === "object" && value !== null
        ? Object.freeze(value)
        : value,
  ) as Artifact;
  artifacts.set(module, artifact);
  return artifact;
}

async function execute(options: WasmRunOptions, task: Task, metrics?: Metrics) {
  const { wasm, entryName, args = [] } = options;
  const module =
    wasm instanceof WebAssembly.Module
      ? wasm
      : await WebAssembly.compile(Uint8Array.from(wasm));
  checkCancelled(task.signal);
  const artifact = readArtifact(module);
  if (!Object.hasOwn(artifact.exports, entryName)) {
    throw new TypeError(`No public Voyd entry named ${entryName}`);
  }
  if (metrics && !artifact.instrument)
    throw new Error("Expected instrumented Voyd module");
  const signature = artifact.exports[entryName];
  const machine = new Machine(artifact, metrics);
  const ctx = new Invocation(machine, {
    task,
    grants: options,
    sync: false,
    end(value): never {
      const raw = fromHost(ctx, signature.result, value);
      return task.group.end(toHost(ctx, signature.result, raw));
    },
  });
  machine.context = ctx;
  machine.exports = new WebAssembly.Instance(
    module,
    createImports(module, machine),
  ).exports;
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
    const raw = await ctx.execute(entryName, signature, inputs);
    return toHost(ctx, signature.result, raw);
  } catch (error) {
    throw located(error, signature.span);
  }
}
