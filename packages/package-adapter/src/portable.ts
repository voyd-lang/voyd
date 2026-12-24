import {
  checkedContract,
  defineVoydPackageAdapter,
  type VoydPackageAdapter,
  type VoydPackageAdapterContract,
  type VoydExternalFunction,
  type VoydDtoSchema,
} from "./adapter.js";

// A separate, import-free core Wasm module with no access to the Voyd
// instance. Guest memory belongs to the provider and can grow on either call.
const section = "voyd.adapter.1";
const maxBytes = 64 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const compile = (input: Uint8Array | WebAssembly.Module) =>
  input instanceof WebAssembly.Module
    ? input
    : new WebAssembly.Module(Uint8Array.from(input));

/** Check metadata and the export surface without executing a start function. */
export function readPortableVoydPackageAdapterContract(
  input: Uint8Array | WebAssembly.Module,
): VoydPackageAdapterContract {
  const module = compile(input);
  if (WebAssembly.Module.imports(module).length)
    throw new Error(
      "Portable adapters must not import host functions or memory",
    );
  const sections = WebAssembly.Module.customSections(module, section);
  if (sections.length !== 1)
    throw new Error(`Expected exactly one ${section} contract`);
  const contract: VoydPackageAdapterContract = JSON.parse(
    decoder.decode(sections[0]),
  );
  if (
    !Array.isArray(contract?.interfaces) ||
    !Array.isArray(contract.functions) ||
    !contract.functions.length
  )
    throw new Error("Invalid portable adapter contract");
  const verified = checkedContract(contract);
  for (const fn of verified.functions) {
    if (fn.kind !== "sync" || fn.capabilities.length)
      throw new Error(
        "Portable adapters support pure synchronous functions only",
      );
  }
  const exports = new Map(
    WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]),
  );
  if (
    exports.get("memory") !== "memory" ||
    exports.get("voyd_adapter_alloc") !== "function" ||
    exports.get("voyd_adapter_call") !== "function"
  )
    throw new Error("Invalid portable adapter exports");
  return verified;
}

export function createPortableVoydPackageAdapter(
  input: Uint8Array | WebAssembly.Module,
): VoydPackageAdapter {
  const module = compile(input);
  const contract = readPortableVoydPackageAdapterContract(module);
  const methods = new Map<string, Record<string, VoydExternalFunction>>();
  const call = new PortableCall(module);
  contract.functions.forEach((fn, index) => {
    const table = methods.get(fn.interfaceId) ?? Object.create(null);
    methods.set(fn.interfaceId, table);
    table[fn.functionName] = (...args: unknown[]) => {
      if (args.length !== fn.params.length)
        throw new Error("Unexpected portable adapter arity");
      const values = args.map((v, i) => convert(fn.params[i]!, v, true));
      return convert(fn.result, call.invoke(index, values), false);
    };
  });
  const provider = defineVoydPackageAdapter(
    contract,
    Object.fromEntries(methods),
  );
  call.initialize();
  return provider;
}

class PortableCall {
  private instance?: WebAssembly.Instance;
  constructor(private readonly module: WebAssembly.Module) {}

  initialize() {
    const instance = new WebAssembly.Instance(this.module);
    this.instance = instance;
    return instance;
  }

  invoke(index: number, args: unknown[]): unknown {
    const bytes = encoder.encode(JSON.stringify(args));
    if (bytes.length > maxBytes)
      throw new RangeError("Portable adapter arguments too large");
    const api = (this.instance ?? this.initialize()).exports;
    const memory = api.memory as WebAssembly.Memory;
    let response: unknown;
    try {
      const offset = (api.voyd_adapter_alloc as CallableFunction)(bytes.length);
      if (!Number.isInteger(offset))
        throw new Error("Invalid adapter allocation");
      new Uint8Array(memory.buffer, offset >>> 0, bytes.length).set(bytes);
      const reply = (api.voyd_adapter_call as CallableFunction)(index);
      if (typeof reply !== "bigint")
        throw new Error("Expected an i64 portable reply");
      const start = Number(BigInt.asUintN(32, reply));
      const length = Number(BigInt.asUintN(64, reply) >> 32n);
      if (length > maxBytes)
        throw new RangeError("Portable adapter reply too large");
      response = JSON.parse(
        decoder.decode(new Uint8Array(memory.buffer, start, length)),
      );
    } catch (error) {
      // A trap may leave the module in the middle of a call.
      this.instance = undefined;
      throw error;
    }
    if (
      !Array.isArray(response) ||
      response.length !== 2 ||
      typeof response[0] !== "boolean"
    )
      throw new Error("Invalid portable adapter reply");
    if (!response[0]) {
      if (typeof response[1] !== "string")
        throw new Error("Invalid portable adapter error");
      throw new Error(response[1]);
    }
    return response[1];
  }
}

// Use the same tagged scalars as the Wasmtime host. Walk the schema so
// record fields with tag-like names always remain ordinary data.
function convert(
  type: VoydDtoSchema,
  value: unknown,
  encode: boolean,
): unknown {
  const fail = (): never => {
    throw new TypeError("Invalid portable adapter " + type.kind);
  };
  const tag = (name: string): unknown => {
    if (
      !object(value) ||
      Object.keys(value).length !== 1 ||
      !Object.hasOwn(value, name)
    )
      return fail();
    return value[name];
  };
  switch (type.kind) {
    case "void":
      if (encode && value == null) return null;
      return value === null ? undefined : fail();
    case "bool":
      return typeof value === "boolean" ? value : fail();
    case "string":
      return typeof value === "string" && !/[\ud800-\udfff]/u.test(value)
        ? value
        : fail();
    case "i32":
      return typeof value === "number" && (value | 0) === value
        ? value
        : fail();
    case "bytes": {
      if (encode)
        return value instanceof Uint8Array
          ? { $bytes: Array.from(value) }
          : fail();
      const data = tag("$bytes");
      return Array.isArray(data) &&
        data.every((n) => Number.isInteger(n) && n >= 0 && n < 256)
        ? Uint8Array.from(data)
        : fail();
    }
    case "i64": {
      if (encode)
        return typeof value === "bigint" && BigInt.asIntN(64, value) === value
          ? { $i64: String(value) }
          : fail();
      const n = tag("$i64");
      if (typeof n !== "string" || !/^-?\d{1,19}$/.test(n)) return fail();
      const integer = BigInt(n);
      return BigInt.asIntN(64, integer) === integer ? integer : fail();
    }
    case "f32":
    case "f64": {
      if (typeof value === "number") {
        if (!encode) return Number.isFinite(value) ? value : fail();
        if (Object.is(value, -0)) return { $float: "-0" };
        return Number.isFinite(value) ? value : { $float: String(value) };
      }
      if (encode) return fail();
      const n = tag("$float");
      return typeof n === "string" &&
        ["NaN", "Infinity", "-Infinity", "-0"].includes(n)
        ? Number(n)
        : fail();
    }
    case "array":
      return Array.isArray(value)
        ? value.map((item) => convert(type.element, item, encode))
        : fail();
    case "record":
    case "union": {
      if (!object(value)) return fail();
      const union = type.kind === "union";
      const fields = union
        ? type.variants.find((v) => v.name === value.$variant)?.fields
        : type.fields;
      if (!fields) return fail();
      const entries: [string, unknown][] = union
        ? [["$variant", value.$variant]]
        : [];
      for (const field of fields) {
        if (!Object.hasOwn(value, field.name)) {
          if (field.optional) continue;
          return fail();
        }
        entries.push([
          field.name,
          convert(field.schema, value[field.name], encode),
        ]);
      }
      return entries.length === Object.keys(value).length
        ? Object.fromEntries(entries)
        : fail();
    }
  }
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
