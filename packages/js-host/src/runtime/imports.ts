import { maySuspend } from "@voyd-lang/lib/abi.js";
import type { Closure, Primitive, Site } from "../contract.js";
import { dataPrimitives } from "../data.js";
import { typeOf, valuePrimitives } from "../values.js";
import { located, UnhandledCapabilityError } from "./errors.js";
import { external } from "./external.js";
import { install, perform, prompt, resume } from "./handlers.js";
import { taskPrimitives } from "./task-operations.js";
import { Invocation, jspi, Machine } from "./machine.js";

type RuntimePrimitive = (ctx: Invocation, site: Site, args: any[]) => unknown;

export function createImports(module: WebAssembly.Module, machine: Machine): WebAssembly.Imports {
  const imports = Object.create(null) as WebAssembly.ModuleImports;
  const box = (value: unknown) => value;
  Object.assign(imports, {
    root: () => machine.context,
    sync: (ctx: Invocation) => Number(ctx.scope.sync),
    enter: (ctx: Invocation) => ctx.enter(),
    leave: (ctx: Invocation) => ctx.leave(),
    panic: (ctx: Invocation, index: number) => {
      const site = ctx.artifact.sites[index];
      ctx.panic(site.span, site.name ?? "panic");
    },
    box_bool: Boolean, unbox_bool: Number,
    box_i32: box, unbox_i32: box, box_i64: box, unbox_i64: box,
    box_f32: box, unbox_f32: box, box_f64: box, unbox_f64: box,
  });
  for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
    if (namespace !== "voyd" || kind !== "function") {
      throw new WebAssembly.LinkError(`Unsupported import ${namespace}.${name}`);
    }
    if (Object.hasOwn(imports, name)) continue;
    const sync = name.startsWith("sync_");
    const op = sync ? name.slice(5) : name;
    const fn = primitiveImport(op);
    imports[name] = !sync && maySuspend(op) && jspi.Suspending
      ? new jspi.Suspending(fn)
      : fn;
  }
  return { voyd: imports };
}

const primitiveImport = (op: string) => {
  const impl = lookup(runtimePrimitives, op) ?? lookup(valuePrimitives, op) ?? lookup(dataPrimitives, op);
  return (ctx: Invocation, index: number, pack: unknown) => {
    const site = ctx.artifact.sites[index];
    try {
      const fn = impl ?? lookup(ctx.scope.grants.primitives, op);
      if (!fn) {
        throw new UnhandledCapabilityError(`No grant for Voyd primitive ${op}`, site.span);
      }
      const args = unpack(ctx.machine.exports, pack);
      const result = fn(ctx, site, args);
      if (!(result instanceof Promise)) return result;
      return result.catch((error) => { throw located(error, site.span); });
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

const runtimePrimitives: Record<string, RuntimePrimitive> = {
  ...taskPrimitives,
  external,
  perform, prompt, resume, with: install,
  assert(ctx, site, [condition, message]) {
    if (!condition) ctx.panic(site.span, message ? `Assertion failed: ${message}` : "Assertion failed");
  },
  panic_message(ctx, site, [message]) { ctx.panic(site.span, String(message)); },
  closure: (_ctx, site, captures): Closure => ({ target: site.name!, captures }),
  invoke: (ctx, _site, [fn, ...args]) => ctx.invoke(fn, args),
  dispatch(ctx, site, args) {
    const receiver = site.name === "mutable" ? args[0].get() : args[0];
    const type = typeOf(receiver);
    const target = lookupTarget(site, type);
    if (!target) return ctx.panic(site.span, `No trait implementation for ${type}`);
    return ctx.invoke({ target, captures: [] }, args);
  },
};

function lookupTarget(site: Site, type: string) {
  return site.targets && Object.hasOwn(site.targets, type) ? site.targets[type] : undefined;
}
