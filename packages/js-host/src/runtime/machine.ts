import type { Signature } from "@voyd-lang/lib/abi.js";
import { scalarPlan } from "@voyd-lang/lib/scalar-entry.js";
import type {
  RuntimeExports,
  callbackExports,
  outcomeExports,
} from "@voyd-lang/lib/wasm-exports.js";
import type {
  Artifact,
  Closure,
  Context,
  Metrics,
  PreparedCallback,
  RequestCallback,
  Site,
  Span,
} from "../contract.js";
import { Bridge } from "./bridge.js";
import { located, VoydPanic } from "./errors.js";
import type { NativeAdapters } from "./native.js";
import type { RequestGrants } from "./options.js";
import { drive } from "./requests.js";
import { bindScalarCallback, prepareArguments } from "./scalar-callback.js";
import {
  checkCancelled,
  combinedSignal,
  type Task,
  TaskGroup,
} from "./task.js";

type Scope = {
  grants: RequestGrants;
  task: Task;
  sync: boolean;
  end?: (result: unknown) => never;
};

// Only these transfers may execute Voyd code and call back into adapters.
type Transfer = keyof typeof callbackExports | "$fork" | "$resume";
type Accessor = Exclude<keyof typeof outcomeExports, Transfer>;

/** One instance per run. The module owns all data, continuations and counters.
 * Distinct tasks and incoming web requests can drive it independently. */
export class Machine {
  readonly bridge: Bridge;

  constructor(
    readonly artifact: Artifact,
    private readonly exports: WebAssembly.Exports = Object.create(null),
    private readonly bindings?: NativeAdapters,
  ) {
    this.bridge = new Bridge(artifact, exports);
  }

  get metrics(): Metrics {
    const read = (key: keyof Metrics) =>
      this.artifact.instrument ? this.metric(key) : 0;
    return {
      peakLiveFrames: read("peakLiveFrames"),
      fullTableCopies: read("fullTableCopies"),
      allocatedBytes: read("allocatedBytes"),
      copiedEntries: read("copiedEntries"),
      growthEvents: read("growthEvents"),
      peakLiveBytes: read("peakLiveBytes"),
    };
  }

  metric(key: keyof Metrics | "liveFrames"): number {
    return Number(this.dispatch("$metric." + key, [])) >>> 0;
  }

  /** Only a closed, import-free Wasm call can bypass task setup. It cannot
   * leave the instance, acquire grants or suspend on a host operation. */
  prepareCallback(ctx: Invocation, fn: Closure): PreparedCallback | undefined {
    const binding = this.bindClosure(fn);
    if (!binding) return;
    const { signature, bound, captures } = binding;
    const entry = signature.callback;
    if (
      entry?.version !== 1 ||
      entry.captures !== bound.captures.length ||
      signature.suspending ||
      signature.effects.length
    )
      return;
    const closed = ctx.restricted();
    const prepared: PreparedCallback = {
      invoke: (args) => closed.invoke(bound, args),
    };
    if (!entry.scalar) return prepared;
    const plan = scalarPlan(this.artifact.types, signature, entry.captures);
    if (!plan) return prepared;
    prepared.scalar = bindScalarCallback({
      inputs: plan.inputs,
      results: plan.results,
      captures,
      signal: closed.signal,
      entry: this.exported(entry.scalar),
      onTrap: (error) => located(this.trap(error), signature.span),
    });
    return prepared;
  }

  prepareRequestCallback(
    ctx: Invocation,
    fn: Closure,
  ): RequestCallback | undefined {
    if (ctx.scope.sync) return;
    const binding = this.bindClosure(fn);
    if (!binding) return;
    const { signature, bound, captures } = binding;
    const entry = signature.request;
    if (entry?.version !== 1 || !signature.suspending) return;
    if (entry.captures !== bound.captures.length) return;
    const plan = scalarPlan(this.artifact.types, signature, entry.captures);
    if (!plan) return;
    const prepare = prepareArguments(plan.inputs, captures);
    const start = this.exported(entry.start);
    const project = this.exported(entry.project);
    const single = plan.results.length === 1;
    const finish = (answer: unknown): readonly number[] => {
      const result = project(answer);
      return single ? [result] : result;
    };
    return {
      inputs: plan.inputs,
      results: plan.results,
      invoke: (grants, values) =>
        ctx.withRequest(grants, async (execution) => {
          const args = prepare(values);
          checkCancelled(execution.signal);
          let outcome: unknown;
          try {
            outcome = Reflect.apply(start, undefined, args);
          } catch (error) {
            throw located(this.trap(error), signature.span);
          }
          return drive(execution, outcome, finish);
        }),
    };
  }

  private bindClosure(fn: Closure) {
    if (this.bindings) return;
    const { target } = fn;
    if (!Object.hasOwn(this.artifact.functions, target)) return;
    const signature = this.artifact.functions[target];
    if (!signature.callback && !signature.request) return;
    const bound = { target, captures: [...fn.captures] };
    const captures = this.bridge.captures(fn, bound);
    if (captures === undefined) return;
    return { signature, bound, captures };
  }

  /** Application entry signatures come from the compiled module. Every
   * later transfer uses the fixed embedding contract and reinstalls the
   * same task-local grants, even after a platform wait. */
  entry(ctx: Invocation, name: string, args: unknown[]): unknown {
    return this.bindings
      ? this.bindings.enter(ctx, () => this.dispatch(name, args))
      : this.dispatch(name, args);
  }

  enter<K extends Transfer>(
    ctx: Invocation,
    name: K,
    ...args: Parameters<RuntimeExports[K]>
  ): unknown {
    return this.entry(ctx, name, args);
  }

  call<K extends Accessor>(
    name: K,
    ...args: Parameters<RuntimeExports[K]>
  ): ReturnType<RuntimeExports[K]> {
    return this.dispatch(name, args) as ReturnType<RuntimeExports[K]>;
  }

  private dispatch(name: string, args: unknown[]): unknown {
    const fn = this.exported(name);
    try {
      return fn(...args);
    } catch (error) {
      throw this.trap(error);
    }
  }

  private exported(name: string): CallableFunction {
    const fn = this.exports[name];
    if (!Object.hasOwn(this.exports, name) || typeof fn !== "function")
      throw new WebAssembly.LinkError(`Unknown Wasm function ${name}`);
    return fn;
  }

  private trap(error: unknown): unknown {
    try {
      // Only a marked language panic is translated. Preserve native frames
      // so the SDK can resolve original call sites through the source map.
      if (!(error instanceof WebAssembly.RuntimeError)) return error;
      const index = this.exported("$panicSite")();
      const site = this.artifact.sites[index];
      if (!site) return error;
      const message = this.bridge.unpack(this.exported("$panicMessage")());
      const panic = new VoydPanic(String(message), site.span);
      if (error.stack)
        panic.stack = error.stack.replace(/^[^\n]*/, () => String(panic));
      return panic;
    } finally {
      // A native stack limit can surface as a RangeError. It still exits
      // all active scopes, including any outstanding shared update.
      this.exported("$resetPanic")();
    }
  }
}

/** A task's grants stay on the host. No execution context crosses into Wasm. */
export class Invocation implements Context {
  readonly artifact: Artifact;

  constructor(
    readonly machine: Machine,
    readonly scope: Scope,
  ) {
    this.artifact = machine.artifact;
  }

  get metrics() {
    return this.machine.metrics;
  }

  get signal() {
    return this.scope.task.signal;
  }

  panic(span: Span, message: string): never {
    throw new VoydPanic(message, span);
  }

  requireAsync(site: Site): void {
    if (this.scope.sync)
      this.panic(site.span, "Cannot suspend within a synchronous callback");
  }

  invoke(fn: Closure, args: unknown[]): unknown {
    checkCancelled(this.signal);
    if (!Object.hasOwn(this.artifact.functions, fn.target))
      throw new TypeError(`Unknown callback ${fn.target}`);
    const signature = this.artifact.functions[fn.target];
    const values = [...fn.captures, ...args];
    if (values.length !== signature.params.length)
      throw new TypeError(
        `${fn.target} expected ${signature.params.length} arguments, got ${values.length}`,
      );
    const { bridge } = this.machine;
    try {
      const outcome = this.machine.enter(
        this,
        this.scope.sync ? "$sync" : "$apply",
        bridge.token(fn.target),
        bridge.args(values, signature.params),
      );
      return this.scope.sync || !signature.suspending
        ? bridge.unpack(outcome)
        : drive(this, outcome, (value) => bridge.unpack(value));
    } catch (error) {
      throw located(error, signature.span);
    }
  }

  invokeSync(fn: Closure, args: unknown[]) {
    return this.restricted().invoke(fn, args);
  }

  prepareCallback(fn: Closure) {
    return this.machine.prepareCallback(this, fn);
  }

  prepareRequestCallback(fn: Closure) {
    return this.machine.prepareRequestCallback(this, fn);
  }

  /** Closed initializers and synchronous callbacks may call a declared
   * synchronous adapter. They never acquire the caller's capabilities. */
  restricted(): Invocation {
    if (this.scope.sync) return this;
    const { task, grants } = this.scope;
    return new Invocation(this.machine, {
      task,
      sync: true,
      grants: { adapters: grants.adapters },
    });
  }

  async withRequest<T>(
    grants: RequestGrants,
    work: (ctx: Invocation) => Promise<T>,
  ): Promise<T> {
    const signal = combinedSignal(this.signal, grants.signal);
    const group = new TaskGroup({ ...grants, signal });
    return group.run((task) =>
      work(new Invocation(this.machine, { grants, task, sync: false })),
    ) as Promise<T>;
  }

  /** The child snapshots handler environments before its parent resumes.
   * A child can return any language value, including a closure or a Ref.
   * Keep it in Wasm even when the task result passes through the scheduler. */
  async fork(request: unknown, task: Task) {
    const child = new Invocation(this.machine, { ...this.scope, task });
    const outcome = this.machine.enter(child, "$fork", request);
    // The parent request is still live during $fork. Queue the child's
    // first platform action so nested spawns never recurse in JavaScript.
    await Promise.resolve();
    return drive(child, outcome, (value) => value);
  }

  execute(name: string, signature: Signature, args: unknown[]): unknown {
    checkCancelled(this.signal);
    const { bridge } = this.machine;
    const inputs = args.map((value, i) =>
      bridge.native(value, signature.params[i]),
    );
    const result = this.machine.entry(this, signature.wasmName ?? name, inputs);
    return signature.suspending
      ? drive(this, result, (value) => bridge.unpack(value))
      : bridge.fromNative(result, signature.result);
  }
}
