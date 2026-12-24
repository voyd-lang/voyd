import { OutcomeStatus, type Signature } from "@voyd-lang/lib/abi.js";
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
import type { RequestLifetime } from "../request-scope.js";
import { checkCancelled, RequestCancellation } from "./cancellation.js";
import { Bridge } from "./bridge.js";
import { located, VoydPanic } from "./errors.js";
import type { NativeAdapters } from "./native.js";
import type { RequestGrants } from "./options.js";
import { drive } from "./requests.js";
import { bindRequestCallback } from "./request-callback.js";
import { bindScalarCallback } from "./scalar-callback.js";
import { combinedSignal, type Task, TaskGroup } from "./task.js";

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
  readonly #fixed: Pick<
    RuntimeExports,
    "$status" | "$site" | "$args" | "$resume"
  >;

  constructor(
    readonly artifact: Artifact,
    private readonly exports: WebAssembly.Exports = Object.create(null),
    private readonly bindings?: NativeAdapters,
  ) {
    this.bridge = new Bridge(artifact, exports);
    this.#fixed = exports as unknown as RuntimeExports;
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
    const entry = signature.request ?? signature.callback;
    if (entry?.version !== 1 || entry.captures !== bound.captures.length)
      return;
    return bindRequestCallback({
      ctx,
      signature,
      entry,
      captures,
      exported: (name) => this.exported(name),
      onTrap: (error) => located(this.trap(error), signature.span),
    });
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

  // The fixed outcome accessors do not transfer control to user code.
  // Read the site only for a live handle. Keep invalid/replayed handles
  // distinct from completed results.
  requestSite(outcome: unknown): number | undefined {
    try {
      const status = this.#fixed.$status(outcome);
      if (status === OutcomeStatus.Done) return;
      if (status === OutcomeStatus.Request) return this.#fixed.$site(outcome);
    } catch (error) {
      throw this.trap(error);
    }
    throw new Error("Expected a live Voyd request");
  }

  requestArguments(outcome: unknown) {
    try {
      return this.#fixed.$args(outcome);
    } catch (error) {
      throw this.trap(error);
    }
  }

  resume(ctx: Invocation, handle: unknown, answer: unknown) {
    if (this.bindings) return this.enter(ctx, "$resume", handle, answer);
    try {
      return this.#fixed.$resume(handle, answer);
    } catch (error) {
      throw this.trap(error);
    }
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

  get cancellation() {
    return this.scope.task.cancellation;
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
    checkCancelled(this.cancellation);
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

  withRequest<T>(
    grants: RequestGrants,
    work: (ctx: Invocation) => T | Promise<T>,
    lifetime?: RequestLifetime,
  ): Promise<T> {
    const group = lifetime
      ? new TaskGroup(
          grants,
          new RequestCancellation(lifetime, this.signal, grants.signal),
        )
      : new TaskGroup({
          ...grants,
          signal: combinedSignal(this.signal, grants.signal),
        });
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
    checkCancelled(this.cancellation);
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
