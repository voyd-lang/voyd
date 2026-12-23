import type { Handler } from "./handlers.js";
import type { Signature } from "@voyd-lang/lib/abi.js";
import type { Artifact, Closure, Context, Metrics, Site, Span } from "../contract.js";
import type { RequestGrants } from "./options.js";
import { located, VoydPanic } from "./errors.js";
import { checkCancelled, combinedSignal, type Task, TaskGroup } from "./task.js";

type JSPI = {
  Suspending?: new (fn: CallableFunction) => WebAssembly.ImportValue;
  promising?: (fn: CallableFunction) => CallableFunction;
};

export const jspi = WebAssembly as JSPI;

export type Scope = {
  grants: RequestGrants;
  task: Task;
  sync: boolean;
  handlers?: Handler;
};

export class Machine {
  exports!: WebAssembly.Exports;
  context!: Invocation;
  liveFrames = 0;
  readonly metrics: Metrics = {
    peakLiveFrames: 0, fullTableCopies: 0, allocatedBytes: 0, copiedEntries: 0,
    growthEvents: 0, peakLiveBytes: 0,
  };
  readonly #promising = new Map<string, CallableFunction>();
  constructor(readonly artifact: Artifact) {}

  callable(name: string, sync: boolean): CallableFunction {
    const fn = this.exports[name];
    if (typeof fn !== "function") throw new TypeError(`Unknown Wasm function ${name}`);
    if (sync || !jspi.promising) return fn;
    const wrapped = this.#promising.get(name) ?? jspi.promising(fn);
    this.#promising.set(name, wrapped);
    return wrapped;
  }
}

export class Invocation implements Context {
  readonly artifact: Artifact;
  readonly metrics: Metrics;
  #frames = 0;

  constructor(readonly machine: Machine, readonly scope: Scope) {
    this.artifact = machine.artifact;
    this.metrics = machine.metrics;
  }

  get signal() { return this.scope.task.signal; }

  enter() {
    this.#frames++;
    this.machine.liveFrames++;
    this.metrics.peakLiveFrames = Math.max(this.metrics.peakLiveFrames, this.machine.liveFrames);
  }

  leave() {
    if (this.#frames === 0) throw new Error("Unbalanced Voyd frame counters");
    this.#frames--;
    this.machine.liveFrames--;
  }

  unwind() {
    this.machine.liveFrames -= this.#frames;
    this.#frames = 0;
  }

  panic(span: Span, message: string): never {
    throw new VoydPanic(message, span);
  }

  invoke(fn: Closure, args: unknown[]) {
    return this.call(fn, args, this.scope);
  }

  invokeSync(fn: Closure, args: unknown[]) {
    return this.call(fn, args, { ...this.scope, sync: true });
  }

  async invokeRequest(fn: Closure, args: unknown[], grants: RequestGrants) {
    const signal = combinedSignal(this.signal, grants.signal);
    const group = new TaskGroup({ ...grants, signal });
    return group.run((task) => this.call(fn, args, { grants, task, sync: false }));
  }

  call(fn: Closure, args: unknown[], scope: Scope): unknown {
    const signature = this.artifact.functions[fn.target];
    if (!Object.hasOwn(this.artifact.functions, fn.target)) {
      throw new TypeError(`Unknown callback ${fn.target}`);
    }
    const ctx = new Invocation(this.machine, scope);
    return ctx.execute(fn.target, signature, [...fn.captures, ...args]);
  }

  execute(name: string, signature: Signature, args: unknown[]): unknown {
    checkCancelled(this.signal);
    if (signature.params.length !== args.length) {
      throw new TypeError(`${name} expected ${signature.params.length} arguments, got ${args.length}`);
    }
    const values = args.map((value, i) => signature.params[i] === "bool" ? Number(value) : value);
    const result = (value: unknown) => signature.result === "bool" ? Boolean(value) : value;
    const fn = this.machine.callable(name, this.scope.sync);
    try {
      const value = this === this.machine.context ? fn(...values) : fn(this, ...values);
      if (value instanceof Promise) {
        return value.then(result).finally(() => this.unwind());
      }
      this.unwind();
      return result(value);
    } catch (error) {
      this.unwind();
      throw located(error, signature.span);
    }
  }

  requireAsync(site: Site): void {
    if (this.scope.sync) {
      this.panic(site.span, "Cannot suspend within an exclusive shared update");
    }
    if (!jspi.promising || !jspi.Suspending) {
      throw new Error("This operation requires WebAssembly JavaScript Promise Integration (JSPI)");
    }
  }
}
