import { maySuspend } from "@voyd-lang/lib/abi.js";
import type { Closure, Primitive, Site } from "../contract.js";
import { dataPrimitives } from "../data.js";
import { specialize, valuePrimitives } from "../values.js";
import { located, UnhandledCapabilityError } from "./errors.js";
import { dispatch, trait } from "./dispatch.js";
import { waitFor } from "./suspension.js";
import { external } from "./external.js";
import { install, perform, prompt, resume } from "./handlers.js";
import { checkCancelled } from "./task.js";
import { taskPrimitives } from "./task-operations.js";
import { Invocation, jspi, Machine } from "./machine.js";

type RuntimePrimitive = (ctx: Invocation, site: Site, args: any[]) => unknown;

export function createImports(
  module: WebAssembly.Module,
  machine: Machine,
): WebAssembly.Imports {
  const imports = Object.create(null) as WebAssembly.ModuleImports;
  const box = (value: unknown) => value;
  Object.assign(imports, {
    root: () => machine.context,
    sync: (ctx: Invocation) => Number(ctx.synchronous),
    enter: (ctx: Invocation) => ctx.enter(),
    leave: (ctx: Invocation) => ctx.leave(),
    panic: (ctx: Invocation, index: number) => {
      const site = ctx.artifact.sites[index];
      ctx.panic(site.span, site.name ?? "panic");
    },
    box_bool: Boolean,
    unbox_bool: Number,
    box_i32: box,
    unbox_i32: box,
    box_i64: box,
    unbox_i64: box,
    box_f32: box,
    unbox_f32: box,
    box_f64: box,
    unbox_f64: box,
  });
  for (const { module: namespace, name, kind } of WebAssembly.Module.imports(
    module,
  )) {
    if (namespace !== "voyd" || kind !== "function") {
      throw new WebAssembly.LinkError(
        `Unsupported import ${namespace}.${name}`,
      );
    }
    if (Object.hasOwn(imports, name)) continue;
    const sync = name.startsWith("sync_");
    const op = sync ? name.slice(5) : name;
    const fn = primitiveImport(op);
    if (!sync && maySuspend(op) && jspi.Suspending && jspi.promising) {
      machine.suspending = true;
      imports[name] = new jspi.Suspending(fn);
    } else {
      imports[name] = fn;
    }
  }
  return { voyd: imports };
}

const primitiveImport = (op: string) => {
  const impl =
    lookup(runtimePrimitives, op) ??
    lookup(valuePrimitives, op) ??
    lookup(dataPrimitives, op);
  return (ctx: Invocation, index: number, pack: unknown) => {
    const site = ctx.artifact.sites[index];
    try {
      const fn = impl ?? lookup(ctx.scope.grants.primitives, op);
      if (!fn) {
        throw new UnhandledCapabilityError(
          `No grant for Voyd primitive ${op}`,
          site.span,
        );
      }
      if (maySuspend(op)) checkCancelled(ctx.signal);
      // Foreign primitives may have host side effects. Reject a potential
      // wait in a synchronous critical section before calling foreign code.
      if (!impl && maySuspend(op)) ctx.requireAsync(site);
      const args = unpack(ctx.machine.exports, pack);
      const result = fn(ctx, site, args);
      if (!(result instanceof Promise)) return specialize(ctx, site, result);
      if (ctx.synchronous || !maySuspend(op)) {
        void result.catch(() => undefined);
        ctx.requireAsync(site);
        throw new TypeError(`Synchronous primitive ${op} returned a promise`);
      }
      const waited = impl ? result : waitFor(ctx, result);
      return waited.then(
        (value) => specialize(ctx, site, value),
        (error) => {
          throw located(error, site.span);
        },
      );
    } catch (error) {
      throw located(error, site.span);
    }
  };
};

function lookup<T extends RuntimePrimitive | Primitive>(
  entries: Record<string, T> | undefined,
  key: string,
): T | undefined {
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

function unpack(exports: WebAssembly.Exports, pack: unknown): unknown[] {
  const size = (exports.$len as CallableFunction)(pack) as number;
  const at = exports.$at as CallableFunction;
  const args = new Array<unknown>(size);
  for (let index = 0; index < size; index++) args[index] = at(pack, index);
  return args;
}

const evaluating = Symbol("constant initializer");

const runtimePrimitives: Record<string, RuntimePrimitive> = {
  ...taskPrimitives,
  external,
  perform,
  prompt,
  resume,
  with: install,
  assert(ctx, site, [condition, message]) {
    if (!condition)
      ctx.panic(
        site.span,
        message ? `Assertion failed: ${message}` : "Assertion failed",
      );
  },
  panic_message(ctx, site, [message]) {
    ctx.panic(site.span, String(message));
  },
  constant(ctx, site) {
    const { constants } = ctx.machine;
    const target = site.name!;
    const current = constants.get(target);
    if (current === evaluating)
      return ctx.panic(site.span, "Recursive constant initializer");
    if (constants.has(target)) return current;
    constants.set(target, evaluating);
    try {
      const value = ctx.invokeSync({ target, captures: [] }, []);
      constants.set(target, value);
      return value;
    } catch (error) {
      constants.delete(target);
      throw error;
    }
  },
  closure: (_ctx, site, captures): Closure => ({
    target: site.name!,
    captures,
  }),
  invoke: (ctx, _site, [fn, ...args]) => ctx.invoke(fn, args),
  dispatch, trait,
};
