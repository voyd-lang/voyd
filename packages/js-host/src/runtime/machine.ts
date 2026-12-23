import type { Signature } from "@voyd-lang/lib/abi.js";
import type {
  Artifact,
  Closure,
  Context,
  Metrics,
  Site,
  Span,
} from "../contract.js";
import { Bridge } from "./bridge.js";
import { located, VoydPanic } from "./errors.js";
import type { NativeAdapters } from "./native.js";
import type { RequestGrants } from "./options.js";
import { drive } from "./requests.js";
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
    return Number(this.call("$metric." + key)) >>> 0;
  }

  /** Calls that may execute user code reinstall their task-local grants
   * on every entry, including each resumption after a platform wait. */
  enter(ctx: Invocation, name: string, ...args: unknown[]): unknown {
    return this.bindings
      ? this.bindings.enter(ctx, () => this.call(name, ...args))
      : this.call(name, ...args);
  }

  call(name: string, ...args: unknown[]): unknown {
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
    work: (ctx: Context) => Promise<T>,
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
    const result = this.machine.enter(
      this,
      signature.wasmName ?? name,
      ...inputs,
    );
    return signature.suspending
      ? drive(this, result, (value) => bridge.unpack(value))
      : bridge.fromNative(result, signature.result);
  }
}
