import {
  Kind,
  type Artifact,
  type Operation,
  type Signature,
  type TypeInfo,
} from "@voyd-lang/lib/abi.js";
import type { Closure, Context, Place } from "../contract.js";
import { prepareFields, projectOutput, toHost } from "../data/convert.js";
import { sameBytes } from "../data/bytes.js";
import type { RecordPlan } from "@voyd-lang/lib/data-plan.js";
import { brand, record, tuple, typeOf } from "../values.js";
import type { ValueExports } from "@voyd-lang/lib/wasm-exports.js";
import { readBytes, writeBytes } from "./byte-transfer.js";
import { bindComponent, type ComponentCall } from "./component.js";

type CompilerInputs = {
  strings: Map<string, unknown>;
  runtime?: { bytes: Uint8Array; ref: unknown };
};

/** Translate the checked DTOs and callbacks used by host adapters. Only the
 * creating instance can turn an opaque capture or task result back into a
 * value. The host never needs the layout of an object or continuation. */
export class Bridge {
  readonly #wasm: ValueExports;
  readonly #readers = new WeakMap<
    readonly string[],
    ((vec: unknown) => unknown[]) | null
  >();
  readonly #handles = new WeakMap<object, unknown>();
  #last?: WeakRef<CompilerInputs>;
  #originals?: WeakMap<object, string>;
  #inputs?: {
    previous?: CompilerInputs;
    current: CompilerInputs;
  };
  readonly #components = new WeakMap<Operation, ComponentCall | null>();
  readonly #layouts = new WeakMap<
    RecordPlan,
    ReturnType<typeof prepareFields>
  >();

  constructor(
    readonly artifact: Artifact,
    exports: WebAssembly.Exports,
  ) {
    const api = exports as unknown as ValueExports;
    // A compiler predating this accessor could use its name for a
    // quoted application entry. Newer compilers alias that entry.
    const entry = artifact.exports.$byteCopy;
    this.#wasm =
      entry && (entry.wasmName ?? "$byteCopy") === "$byteCopy"
        ? { ...api, $byteCopy: undefined }
        : api;
  }

  // Only an exclusively leased compiler instance can reuse its uploads.
  // The input strings are immutable. A file still goes through the usual
  // source reader and checks before any match here. Keep one weak batch
  // so dropping a project does not pin its buffers in the host.
  async withCompilerInputs<T>(run: () => Promise<T>): Promise<T> {
    const current: CompilerInputs = { strings: new Map() };
    this.#inputs = {
      previous: this.#last?.deref(),
      current,
    };
    try {
      const result = await run();
      this.#last = new WeakRef(current);
      return result;
    } finally {
      this.#inputs = undefined;
    }
  }

  token(name: string): number {
    const token = tokensFor(this.artifact).get(name);
    if (token === undefined)
      throw new WebAssembly.LinkError(`Unknown Voyd token ${name}`);
    return token;
  }

  component(op: Operation) {
    let bound = this.#components.get(op);
    if (bound === undefined) {
      bound = bindComponent(this, this.#wasm, op);
      this.#components.set(op, bound);
    }
    return bound;
  }

  /** Native entry points pass scalars directly. Resumptions, vectors and
   * callback invocations use boxed values for every operand. */
  native(value: unknown, type: string): unknown {
    if (type === "bool") return Number(value);
    return numeric.has(type) ? value : this.pack(value, type);
  }

  result(
    ctx: Context,
    value: unknown,
    { result: type, suspending }: Signature,
  ): unknown {
    if (!suspending) {
      if (type === "bool") return Boolean(value);
      if (type === "void") return undefined;
      if (type === "u32") return (value as number) >>> 0;
      if (type === "u64") return BigInt.asUintN(64, value as bigint);
      if (numeric.has(type)) return toHost(ctx, type, value);
    }
    return this.#project(ctx, type, value);
  }

  /** Lift ordinary grant arguments directly into their checked public shape.
   * Internal operations that exchange closures and places use readArgs. */
  projectArguments(ctx: Context, types: readonly string[], vector: unknown) {
    const w = this.#wasm;
    if (w.$len(vector) !== types.length)
      throw new TypeError("Invalid operation arity");
    return types.map((type, i) => this.#project(ctx, type, w.$at(vector, i)));
  }

  #project(ctx: Context, type: string, value: unknown) {
    const w = this.#wasm;
    const field = w.$recordField;
    return projectOutput(ctx, type, {
      root: value,
      unpack: this.#unpacker(),
      bytes: (ref) => {
        if (ref == null || w.$kind(ref) !== Kind.Text) return;
        if (this.#name(w.$type(ref)) === "Bytes") return readBytes(w, ref);
      },
      array: (ref) => {
        if (ref == null || w.$kind(ref) !== Kind.Array) return;
        const n = w.$size(ref);
        const items = new Array<unknown>(n);
        for (let i = 0; i < n; i++) items[i] = w.$item(ref, i);
        return items;
      },
      // Earlier modules may lack the optional accessor. Their records
      // still go through the complete graph reader.
      records: field && {
        type: (ref) =>
          ref != null && w.$kind(ref) === Kind.Record
            ? this.#name(w.$type(ref))
            : undefined,
        someValue: (ref) => field(ref, this.token("value")),
        layout: (plan) => this.#layout(plan, field),
      },
    });
  }

  // Accessors and token numbers belong to this Wasm instance.
  #layout(plan: RecordPlan, field: NonNullable<ValueExports["$recordField"]>) {
    let layout = this.#layouts.get(plan);
    if (!layout) {
      layout = prepareFields(plan, (name) => {
        const token = this.token(name);
        return (ref) => field(ref, token);
      });
      this.#layouts.set(plan, layout);
    }
    return layout;
  }

  args(values: readonly unknown[], types: readonly string[]): unknown {
    return this.#vector(values.length, (i) => this.pack(values[i], types[i]));
  }

  readArgs(vec: unknown): unknown[] {
    const w = this.#wasm;
    const length = w.$len(vec);
    const args = new Array<unknown>(length);
    for (let i = 0; i < length; i++) args[i] = this.unpack(w.$at(vec, i));
    return args;
  }

  /** Only canonical Wasm scalars have an unambiguous host representation.
   * Bind their checked unbox exports once. Other signatures use the
   * operation's data plan. */
  readScalarArguments(types: readonly string[], vector: unknown) {
    let read = this.#readers.get(types);
    if (read === undefined) {
      read = this.#bindScalars(types) ?? null;
      this.#readers.set(types, read);
    }
    return read?.(vector);
  }

  #bindScalars(types: readonly string[]) {
    const w = this.#wasm;
    const read: ((ref: unknown) => unknown)[] = [];
    for (const type of types) {
      if (type === "bool") read.push((ref) => Boolean(w["$unbox.bool"](ref)));
      else if (type === "u32" || type === "u64")
        read.push((ref) => this.#scalar(ref, type));
      else if (
        type === "i32" ||
        type === "i64" ||
        type === "f32" ||
        type === "f64"
      )
        read.push(w[`$unbox.${type}`]);
      else return;
    }
    return (vec: unknown) => {
      if (w.$len(vec) !== read.length)
        throw new TypeError("Invalid operation arity");
      const values = new Array<unknown>(read.length);
      for (let i = 0; i < read.length; i++) values[i] = read[i](w.$at(vec, i));
      return values;
    };
  }

  /** Bind only the original environment of a closure from this instance.
   * A host-constructed or edited Closure still works via the checked ABI. */
  captures(handle: Closure, fn: Closure): unknown {
    const w = this.#wasm;
    const ref = this.#handles.get(handle);
    if (!ref || w.$kind(ref) !== Kind.Closure) return;
    if (this.#name(w.$target(ref)) !== fn.target) return;
    const vector = w.$captures(ref);
    if (w.$len(vector) !== fn.captures.length) return;
    for (let i = 0; i < fn.captures.length; i++) {
      const handle = fn.captures[i];
      const raw =
        handle === undefined ? null : this.#handles.get(handle as object);
      if (raw !== w.$at(vector, i)) return;
    }
    return vector;
  }

  /** Keep captures and results in Wasm across an asynchronous host call. */
  raw(ref: unknown): unknown {
    if (ref == null) return undefined;
    return this.#remember(Object.freeze(Object.create(null)), ref);
  }

  opaque(value: unknown, type: string): unknown {
    return this.raw(this.#wasm.$opaque(this.token(type), value));
  }

  pack(value: unknown, type?: string): unknown {
    const w = this.#wasm;
    if (value == null) return null;
    switch (typeof value) {
      case "boolean":
        return w["$box.bool"](Number(value));
      case "number":
        if (type === "u32") return w["$box.u32"](value);
        if (type === "f32") return w["$box.f32"](value);
        if (type === "f64") return w["$box.f64"](value);
        return w["$box.i32"](value);
      case "bigint":
        if (type === "u64") return w["$box.u64"](value);
        return w["$box.i64"](value);
      case "string":
        if (this.#inputs && value.length >= 64) {
          const { previous, current } = this.#inputs;
          let ref = previous?.strings.get(value);
          if (ref === undefined) {
            ref = this.#text("String", encoder.encode(value));
            // The compiler can return an unchanged file from an older
            // snapshot. Remember the original only for the lifetime of
            // that exact guest string and only if encoding was lossless.
            if (
              ref &&
              typeof ref === "object" &&
              !/[\ud800-\udfff]/u.test(value)
            )
              (this.#originals ??= new WeakMap()).set(ref, value);
          }
          current.strings.set(value, ref);
          return ref;
        }
        return this.#text("String", encoder.encode(value));
    }
    if (typeof value !== "object")
      throw new TypeError("Unsupported Voyd argument");
    const ref = this.#handles.get(value);
    if (ref !== undefined) return ref;
    if (value instanceof Uint8Array) {
      if (this.#inputs && value.length >= 64) {
        const { previous, current } = this.#inputs;
        const old = previous?.runtime;
        // Bytes arrive in mutable views. Compare against a private copy
        // even when the caller supplies the very same view again.
        if (old && sameBytes(old.bytes, value)) current.runtime = old;
        else {
          const bytes = new Uint8Array(value);
          current.runtime = { bytes, ref: this.#text("Bytes", bytes) };
        }
        return current.runtime.ref;
      }
      return this.#text("Bytes", value);
    }
    const tag = typeOf(value);
    if (!tag) throw new TypeError("Expected a Voyd value from this instance");
    const id = tag === "Array" && type ? type : tag;
    if (Array.isArray(value)) {
      const info = this.#info(id);
      if (info?.kind === "tuple")
        return w.$tuple(this.token(id), this.args(value, info.args ?? []));
      const items = this.#vector(value.length, (i) =>
        this.pack(value[i], info?.args?.[0]),
      );
      return w.$array(this.token(id), items);
    }
    return this.#record(value as Record<string, unknown>, id, type);
  }

  /** Don't recurse through a Wasm graph on the JavaScript call stack. The
   * DTO layer checks the depth at the original field path. Shared subtrees
   * are visited once, including when a private field is a large snapshot. */
  unpack(ref: unknown): unknown {
    return this.#unpacker()(ref);
  }

  #unpacker() {
    const w = this.#wasm;
    const seen = new Map<unknown, unknown>();
    const pending: (() => void)[] = [];
    const visit = (value: unknown): unknown => {
      if (value == null) return undefined;
      const previous = seen.get(value);
      if (previous !== undefined) return previous;
      const kind = w.$kind(value);
      if (kind === Kind.Opaque) return w.$host(value);
      if (kind === Kind.Closure) return this.#closure(value);
      if (kind === Kind.Place) return this.#place(value);
      const type = this.#name(w.$type(value));
      if (kind === Kind.Scalar) return this.#scalar(value, type);
      if (kind === Kind.Text) {
        const text = this.#readText(value, type);
        seen.set(value, text);
        return text;
      }
      if (kind === Kind.Record) {
        const object = record(type, {});
        seen.set(value, object);
        // CustomDto.write takes the original, possibly recursive, private
        // payload. Public projections may still read its visible fields.
        if (this.#info(type)?.custom) this.#remember(object, value);
        pending.push(() => {
          const keys = w.$keys(value);
          const values = w.$values(value);
          const length = w.$len(keys);
          for (let i = 0; i < length; i++) {
            const name = this.#name(w["$unbox.i32"](w.$at(keys, i)));
            object[name] = visit(w.$at(values, i));
          }
        });
        return object;
      }
      if (kind === Kind.Array || kind === Kind.Tuple) {
        const positional = kind === Kind.Tuple;
        const items: unknown[] = positional ? tuple(type, []) : brand([], type);
        seen.set(value, items);
        pending.push(() => {
          const seq = positional ? w.$values(value) : value;
          const length = positional ? w.$len(seq) : w.$size(seq);
          const get = positional ? w.$at : w.$item;
          for (let i = 0; i < length; i++) items.push(visit(get(seq, i)));
        });
        return items;
      }
      // A custom DTO can hide Ref, trait, collection or other private state.
      // Its conversion function receives that exact value back.
      return this.raw(value);
    };
    return (ref: unknown) => {
      const result = visit(ref);
      while (pending.length) pending.pop()!();
      return result;
    };
  }

  #name(token: number): string {
    const name = this.artifact.strings[token];
    if (name === undefined)
      throw new WebAssembly.LinkError(`Invalid Voyd token ${token}`);
    return name;
  }

  #info(id: string): TypeInfo | undefined {
    const { types } = this.artifact;
    return Object.hasOwn(types, id) ? types[id] : undefined;
  }

  #remember<T extends object>(handle: T, ref: unknown): T {
    this.#handles.set(handle, ref);
    return handle;
  }

  #vector(length: number, item: (index: number) => unknown): unknown {
    const result = this.#wasm.$vec(length);
    for (let i = 0; i < length; i++) this.#wasm.$put(result, i, item(i));
    return result;
  }

  #readVector(vec: unknown, read: (ref: unknown) => unknown): unknown[] {
    return Array.from({ length: this.#wasm.$len(vec) }, (_, i) =>
      read(this.#wasm.$at(vec, i)),
    );
  }

  #record(value: Record<string, unknown>, id: string, expected?: string) {
    const w = this.#wasm;
    const fields = Object.keys(value);
    const info = this.#info(id);
    const types = info && fieldTypes(info);
    const keys = this.#vector(fields.length, (i) =>
      w["$box.i32"](this.token(fields[i])),
    );
    const values = this.#vector(fields.length, (i) => {
      const name = fields[i];
      // For optional fields the containing record describes the payload.
      // Some<T> need not have its own metadata row.
      const hint =
        types?.get(name) ??
        (name === "value" && id.startsWith("Some<") ? expected : undefined);
      return this.pack(value[name], hint);
    });
    return w.$record(this.token(id), keys, values);
  }

  #scalar(value: unknown, type: string) {
    if (type === "u32") return this.#wasm["$unbox.i32"](value) >>> 0;
    if (type === "u64")
      return BigInt.asUintN(64, this.#wasm["$unbox.i64"](value));
    if (type === "bool") return Boolean(this.#wasm["$unbox.bool"](value));
    if (type === "i32" || type === "i64" || type === "f32" || type === "f64")
      return this.#wasm[`$unbox.${type}`](value);
    throw new WebAssembly.LinkError(`Unknown scalar type ${type}`);
  }

  #text(type: string, bytes: Uint8Array) {
    const buffer = writeBytes(this.#wasm, bytes);
    return this.#wasm.$text(this.token(type), buffer, 0, bytes.length);
  }

  #readText(value: unknown, type: string) {
    if (type !== "String" && type !== "Bytes") return this.raw(value);
    if (type === "String" && value && typeof value === "object") {
      const original = this.#originals?.get(value);
      if (original !== undefined) return original;
    }
    const bytes = readBytes(this.#wasm, value);
    return type === "String" ? decoder.decode(bytes) : bytes;
  }

  #closure(value: unknown): Closure {
    const target = this.#name(this.#wasm.$target(value));
    const captures = this.#readVector(this.#wasm.$captures(value), (item) =>
      this.raw(item),
    );
    return this.#remember({ target, captures }, value);
  }

  #place(ref: unknown): Place {
    const w = this.#wasm;
    const place: Place = {
      get: () => this.unpack(w.$read(ref)),
      set: (value) => {
        const type = this.#name(w.$type(w.$read(ref)));
        w.$write(ref, this.pack(value, type));
      },
    };
    return this.#remember(place, ref);
  }
}

const numeric = new Set(["i32", "i64", "u32", "u64", "f32", "f64"]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const fields = new WeakMap<TypeInfo, ReadonlyMap<string, string>>();
function fieldTypes(info: TypeInfo) {
  const cached = fields.get(info);
  if (cached) return cached;
  const table = new Map(info.fields?.map(({ name, type }) => [name, type]));
  fields.set(info, table);
  return table;
}

const tokens = new WeakMap<Artifact, ReadonlyMap<string, number>>();
function tokensFor(artifact: Artifact) {
  const cached = tokens.get(artifact);
  if (cached) return cached;
  const table = new Map(artifact.strings.map((text, i) => [text, i] as const));
  tokens.set(artifact, table);
  return table;
}
