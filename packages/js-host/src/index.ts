import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import type { Artifact, Metrics } from "./contract.js";
import { fromHost, toHost } from "./data.js";
import { HostExit, located } from "./runtime/errors.js";
import { createImports } from "./runtime/imports.js";
import { Invocation, Machine } from "./runtime/machine.js";
import type { ManagedRun, WasmRunOptions } from "./runtime/options.js";
import { checkCancelled, type Task, TaskGroup } from "./runtime/task.js";

export type { Artifact, Closure, Context, Metrics, Place, Primitive, Primitives, Site, Span } from "./contract.js";
export type { EffectHandler, EffectControl, ManagedRun, RequestGrants, RunOptions, RunStats, WasmRunOptions } from "./runtime/options.js";
export { CancelledRunError, UnhandledCapabilityError, VoydPanic } from "./runtime/errors.js";
export { systemClock, type Clock } from "./runtime/clock.js";
export { VoydDataError } from "./data.js";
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

export async function measureWasm(options: WasmRunOptions): Promise<Metrics & { value: unknown }> {
  const group = new TaskGroup(options);
  const metrics: Partial<Metrics> = {};
  const value = await group.run((task) => execute(options, task, metrics));
  return { ...metrics, value } as Metrics & { value: unknown };
}

export function readArtifact(module: WebAssembly.Module): Artifact {
  const sections = WebAssembly.Module.customSections(module, ABI_SECTION);
  if (sections.length !== 1) throw new WebAssembly.LinkError(`Expected one ${ABI_SECTION} metadata section`);
  return JSON.parse(new TextDecoder().decode(sections[0])) as Artifact;
}

async function execute(options: WasmRunOptions, task: Task, metrics?: Partial<Metrics>) {
  const { wasm, entryName, args = [] } = options;
  const module = wasm instanceof WebAssembly.Module
    ? wasm
    : await WebAssembly.compile(Uint8Array.from(wasm));
  checkCancelled(task.signal);
  const artifact = readArtifact(module);
  if (!Object.hasOwn(artifact.exports, entryName)) {
    throw new TypeError(`No public Voyd entry named ${entryName}`);
  }
  if (metrics && !artifact.instrument) throw new Error("Expected instrumented Voyd module");
  const signature = artifact.exports[entryName];
  const machine = new Machine(artifact);
  const ctx = new Invocation(machine, { task, grants: options, sync: false });
  machine.context = ctx;
  machine.exports = new WebAssembly.Instance(module, createImports(module, machine)).exports;
  try {
    if (args.length !== signature.params.length) {
      throw new TypeError(`${entryName} expected ${signature.params.length} arguments, got ${args.length}`);
    }
    const inputs = signature.params.map((type, i) => fromHost(ctx, type, args[i]));
    let raw: unknown;
    try {
      raw = await ctx.execute(entryName, signature, inputs);
    } catch (error) {
      if (!(error instanceof HostExit)) throw error;
      raw = fromHost(ctx, signature.result, error.value);
    }
    const value = toHost(ctx, signature.result, raw);
    if (metrics) Object.assign(metrics, machine.metrics);
    return value;
  } catch (error) {
    throw located(error, signature.span);
  }
}
