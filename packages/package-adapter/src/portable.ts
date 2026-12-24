import {
  checkedContract,
  defineProvider,
  type VoydPackageAdapter,
  type VoydPackageAdapterContract,
  type VoydExternalFunction,
  type VoydExternalFunctionContract,
} from "./adapter.js";
import { componentTask } from "./component-task.js";
import { codec, jsName, Transfer } from "./component-codec.js";
import { witInterface } from "./wit.js";

/** A sync Jco binding produced by the package build. No WASI or other
 * host imports are linked. Each adapter owns its own component instance. */
export type ComponentBindings = {
  instantiate: (
    getCoreModule: (name: string) => WebAssembly.Module,
    imports: Record<string, never>,
  ) => unknown;
};

// Supported components contain one import-free core. Read section lengths
// only to locate that module, never interpret the component as JavaScript.
export function componentParts(bytes: Uint8Array) {
  const header = [0, 97, 115, 109, 13, 0, 1, 0];
  if (!header.every((v, i) => bytes[i] === v))
    throw new Error("Expected a Wasm component. Rebuild the portable adapter.");
  let offset = 8;
  let module: Uint8Array | undefined;
  const definitions: Uint8Array[] = [];
  while (offset < bytes.length) {
    const start = offset;
    const id = bytes[offset++]!;
    let length = 0;
    for (let shift = 0; ; shift += 7) {
      const b = bytes[offset++];
      if (b === undefined || (shift === 28 && b > 15))
        throw new Error("Invalid component section length");
      length += (b & 127) * 2 ** shift;
      if (b < 128) break;
    }
    const end = offset + length;
    if (end > bytes.length) throw new Error("Truncated component section");
    if (id === 1) {
      if (module) throw new Error("Expected one portable core module");
      module = bytes.subarray(offset, end);
    } else if (id === 10) {
      throw new Error("Portable adapters cannot contain imports");
    } else if (id !== 0) definitions.push(bytes.subarray(start, end));
    offset = end;
  }
  if (!module) throw new Error("Missing portable core module");
  return { core: module, definitions };
}

export function readPortableVoydPackageAdapterContract(bytes: Uint8Array) {
  return readCoreContract(
    new WebAssembly.Module(Uint8Array.from(componentParts(bytes).core)),
  );
}

export function readCoreContract(
  module: WebAssembly.Module,
): VoydPackageAdapterContract {
  if (WebAssembly.Module.imports(module).length)
    throw new Error(
      "Portable adapters must not import host functions or memory",
    );
  const sections = WebAssembly.Module.customSections(module, "voyd.adapter.1");
  if (sections.length !== 1)
    throw new Error("Expected exactly one voyd.adapter.1 contract");
  const input = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(sections[0]),
  );
  if (!Array.isArray(input?.interfaces))
    throw new Error("Invalid portable adapter contract");
  const contract = checkedContract(input);
  if (
    !contract.functions.length ||
    contract.functions.some(
      (f) => (f.kind === "sync") !== !f.capabilities.length,
    )
  )
    throw new Error("Invalid portable adapter binding kind");
  return contract;
}

type Exports = Record<string, Record<string, (...args: unknown[]) => unknown>>;

export type ComponentInvoke = (inputs: unknown[]) => unknown;
// A host with its own typed lowering may use Jco values directly. Tie this
// privilege to the original method and its frozen signature across grants.
const methodsByFunction = new WeakMap<
  VoydExternalFunction,
  Readonly<{
    contract: VoydExternalFunctionContract;
    invoke: ComponentInvoke;
  }>
>();
export function componentEntry(fn: VoydExternalFunction) {
  return methodsByFunction.get(fn);
}

export function createPortableVoydPackageAdapter(
  bytes: Uint8Array,
  bindings: ComponentBindings,
): VoydPackageAdapter {
  const module = new WebAssembly.Module(
    Uint8Array.from(componentParts(bytes).core),
  );
  const contract = readCoreContract(module);
  const instantiate = () => bindings.instantiate(() => module, {}) as Exports;
  let instance: Exports | undefined = instantiate();
  let active = false;
  const methods = new Map<string, Record<string, VoydExternalFunction>>();
  const calls = new Map<VoydExternalFunction, ComponentInvoke>();
  for (const fn of contract.functions) {
    const id = witInterface(fn.interfaceId).exportName;
    const key = jsName(fn.functionName);
    const table = methods.get(fn.interfaceId) ?? Object.create(null);
    methods.set(fn.interfaceId, table);
    if (typeof instance[id]?.[key] !== "function")
      throw new Error(`Missing component export ${id}#${key}`);
    if (fn.kind === "async") {
      const resume = jsName("resume-" + fn.functionName);
      if (fn.operations && typeof instance[id]?.[resume] !== "function")
        throw new Error("Missing component resume export " + resume);
      table[fn.functionName] = componentTask(fn, () => instantiate()[id]!);
      continue;
    }
    const lower = fn.params.map((p) => codec(p, true));
    const lift = codec(fn.result, false);
    const invoke: ComponentInvoke = (inputs) => {
      if (active) throw new Error("Reentrant portable adapter");
      active = true;
      try {
        const target = (instance ??= instantiate());
        return target[id]![key]!(...inputs);
      } catch (error) {
        // Jco throws the WIT error payload for an ordinary result::err.
        // A trap poisons canonical state. Only reuse healthy instances.
        if (!(error instanceof Error && Object.hasOwn(error, "payload")))
          instance = undefined;
        throw error;
      } finally {
        active = false;
      }
    };
    const method = (...args: unknown[]) => {
      if (args.length !== lower.length)
        throw new Error("Unexpected portable adapter arity");
      const budget = new Transfer();
      const inputs = lower.map((convert, i) => convert(args[i], budget));
      return lift(invoke(inputs), new Transfer());
    };
    calls.set(method, invoke);
    table[fn.functionName] = method;
  }
  const adapter = defineProvider(
    contract,
    Object.fromEntries(methods),
    "component",
  );
  for (const fn of adapter.contract.functions) {
    const method = adapter.implementation[fn.interfaceId]![fn.functionName]!;
    if (fn.kind === "async") continue;
    methodsByFunction.set(
      method,
      Object.freeze({
        contract: fn,
        invoke: calls.get(method)!,
      }),
    );
  }
  return adapter;
}
