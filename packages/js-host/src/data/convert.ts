import {
  MAX_DATA_DEPTH,
  planFor,
  type Plan,
  type RecordPlan,
  type Scalar,
} from "@voyd-lang/lib/data-plan.js";
import type { Context } from "../contract.js";
import { brand, record, tuple, typeOf, variant } from "../values.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";
import { jsonInput } from "./json.js";

/** Resolve and check the complete schema once at registration. */
export const prepareJsonDecoder = (ctx: Context, type: string) =>
  prepareDecoder(ctx, type, true);

export function prepareDecoder(ctx: Context, type: string, json = false) {
  const plan = planFor(ctx.artifact.types, type);
  return (value: unknown, execution: Context = ctx): unknown => {
    if (execution.artifact !== ctx.artifact) {
      throw new TypeError(
        "Cannot use a data decoder from another Wasm artifact",
      );
    }
    return convert(execution, {
      plan,
      value,
      path: "$",
      depth: 0,
      direction: "in",
      json,
    });
  };
}

export const fromHost = (ctx: Context, type: string, value: unknown): unknown =>
  convert(ctx, {
    plan: planFor(ctx.artifact.types, type),
    value,
    path: "$",
    depth: 0,
    direction: "in",
  });

export const toHost = (ctx: Context, type: string, value: unknown): unknown =>
  convert(ctx, {
    plan: planFor(ctx.artifact.types, type),
    value,
    path: "$",
    depth: 0,
    direction: "out",
  });

/** Project checked guest values into their public representation in one
 * pass. Custom conversions and wrapped variants retain the graph reader. */
export function projectOutput(
  ctx: Context,
  type: string,
  guest: {
    root: unknown;
    unpack: (value: unknown) => unknown;
    array: (value: unknown) => unknown[] | undefined;
    // Each read returns an owned copy of a verified guest Bytes value.
    bytes?: (value: unknown) => Uint8Array | undefined;
    records?: {
      type: (value: unknown) => string | undefined;
      someValue: (value: unknown) => unknown;
      layout: (plan: RecordPlan) => ReturnType<typeof prepareFields>;
    };
  },
) {
  function read(
    plan: Plan,
    ref: unknown,
    { path, depth }: Pick<Cursor, "path" | "depth">,
  ): unknown {
    checkDepth(depth, path);
    if (plan.kind === "primitive") {
      if (plan.scalar === "Bytes") {
        const bytes = guest.bytes?.(ref);
        if (bytes) return bytes;
      }
      return scalar(plan.scalar, guest.unpack(ref), path);
    }
    if (plan.kind === "array") {
      const items = guest.array(ref);
      if (items) {
        // Every string is a leaf at the same depth. Large indexes can
        // contain many thousands of them. Check the first depth once
        // and build subsequent paths only for an invalid element.
        if (
          plan.element.kind === "primitive" &&
          plan.element.scalar === "String"
        ) {
          if (items.length) checkDepth(depth + 1, `${path}[0]`);
          for (let i = 0; i < items.length; i++) {
            const value = guest.unpack(items[i]);
            if (!validString(value)) mismatch(`${path}[${i}]`, "String", value);
            items[i] = value;
          }
          return items;
        }
        for (let i = 0; i < items.length; i++) {
          items[i] = read(plan.element, items[i], {
            path: `${path}[${i}]`,
            depth: depth + 1,
          });
        }
        return items;
      }
    }
    const records = guest.records;
    if (records && (plan.kind === "record" || plan.kind === "union")) {
      const id = records.type(ref);
      const member =
        plan.kind === "union"
          ? plan.variants.find(({ payload }) => id === payload.id)
          : undefined;
      const payload = plan.kind === "record" ? plan : member?.payload;
      // Erased names and wrapped payloads need the full conversion below.
      if (payload && !member?.wrapped && id === payload.id) {
        const { template, fields } = records.layout(payload);
        const result: Record<string, unknown> = member
          ? { $variant: member.tag, ...template }
          : { ...template };
        for (const { name, type, optional, get, suffix, append } of fields) {
          const at = path + suffix;
          let item = get(ref);
          if (optional) {
            const kind = records.type(item)?.split("<", 1)[0];
            if (kind === "None") continue;
            if (kind !== "Some")
              mismatch(at, "Some or None", guest.unpack(item));
            item = records.someValue(item);
          }
          const value = read(type, item, { path: at, depth: depth + 1 });
          // A later key may shadow an inherited setter such as __proto__.
          if (append && name in result) {
            Object.defineProperty(result, name, {
              value,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          } else result[name] = value;
        }
        return result;
      }
    }
    return convert(ctx, {
      plan,
      path,
      depth,
      direction: "out",
      value: guest.unpack(ref),
    });
  }
  return read(planFor(ctx.artifact.types, type), guest.root, {
    path: "$",
    depth: 0,
  });
}

/** Bind accessors and predeclare the required prefix. Append the remaining
 * fields in order as we read them. Deleting absent optionals from a full
 * template can put every record into dictionary mode on V8. */
export function prepareFields(
  plan: RecordPlan,
  bind: (name: string) => (ref: unknown) => unknown,
) {
  const first = plan.fields.findIndex((field) => field.optional);
  const prefix = first < 0 ? plan.fields : plan.fields.slice(0, first);
  const template = Object.fromEntries(
    prefix.map(({ name }) => [name, undefined]),
  );
  const fields = plan.fields.map(({ name, type, optional }, index) => ({
    append: index >= prefix.length,
    name,
    type,
    optional,
    get: bind(name),
    suffix: fieldPath("", name),
  }));
  return { template, fields };
}

type Cursor = {
  plan: Plan;
  value: unknown;
  path: string;
  depth: number;
  direction: "in" | "out";
  json?: boolean;
};

type Step = Omit<Cursor, "plan" | "depth"> & {
  next: (plan: Plan, value: unknown, path?: string) => unknown;
};

/** Host DTOs are validated and copied before any value reaches WasmGC.
 * The compiled module owns the Voyd data codecs and their failure policy. */
function convert(ctx: Context, current: Cursor): unknown {
  const { plan, path, depth } = current;
  checkDepth(depth, path);
  if (plan.kind === "primitive") {
    const raw = current.json
      ? jsonInput(plan.scalar, current.value, path)
      : current.value;
    return scalar(plan.scalar, raw, path);
  }
  const next = (type: Plan, input: unknown, at = path) =>
    convert(ctx, {
      ...current,
      plan: type,
      value: input,
      path: at,
      depth: plan.kind === "custom" ? depth : depth + 1,
    });
  const step = { ...current, next };
  switch (plan.kind) {
    case "custom":
      return custom(ctx, plan, step);
    case "array":
    case "tuple":
      return sequence(plan, step);
    case "record":
      return fields(plan, step);
    case "union":
      return union(plan, step);
  }
}

function sequence(
  plan: Extract<Plan, { kind: "array" | "tuple" }>,
  step: Step,
) {
  const { value, path, next, direction } = step;
  if (!Array.isArray(value)) mismatch(path, plan.name, value);
  if (plan.kind === "tuple" && value.length !== plan.items.length) {
    mismatch(path, `tuple of length ${plan.items.length}`, value);
  }
  const items: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const at = `${path}[${index}]`;
    const item = property(value, String(index), at);
    items.push(
      next(plan.kind === "tuple" ? plan.items[index] : plan.element, item, at),
    );
  }
  if (direction === "out") return items;
  return plan.kind === "tuple" ? tuple(plan.id, items) : brand(items, plan.id);
}

function union(plan: Extract<Plan, { kind: "union" }>, step: Step) {
  const { direction, value, path } = step;
  const tag =
    direction === "in"
      ? property(asObject(value, path), "$variant", path)
      : typeOf(value);
  const member = plan.variants.find(({ tag: name, payload }) =>
    direction === "in" ? tag === name : sameNominal(tag, payload.id),
  );
  if (!member)
    throw new VoydDataError({
      category: "InvalidVariant",
      path,
      expected: plan.variants.map(({ tag }) => tag).join(" | "),
      actual: typeof tag === "string" ? tag : typeof tag,
    });
  const input =
    member.wrapped && direction === "out"
      ? record(member.payload.id, { value })
      : value;
  const result = fields(member.payload, { ...step, value: input }, member.tag);
  return member.wrapped && direction === "in" ? result.value : result;
}

function custom(
  ctx: Context,
  plan: Extract<Plan, { kind: "custom" }>,
  step: Step,
) {
  const { direction, path, next, value } = step;
  const invoke = (target: string, argument: unknown) =>
    ctx.invokeSync({ target, captures: [] }, [argument]);
  if (direction === "out") {
    if (!sameNominal(typeOf(value), plan.id)) mismatch(path, plan.id, value);
    return next(plan.representation, invoke(plan.write, value));
  }
  const outcome = invoke(plan.read, next(plan.representation, value));
  const result = asObject(outcome, path);
  const status = typeOf(outcome).split("<", 1)[0];
  if (status === "Ok" && sameNominal(typeOf(result.value), plan.id)) {
    return result.value;
  }
  if (status !== "Err")
    mismatch(path, `Result<${plan.name}, CustomDtoError>`, outcome);
  const cause = asObject(result.error, path);
  if (typeof cause.code !== "string" || typeof cause.message !== "string") {
    mismatch(path, "CustomDtoError", cause);
  }
  throw new VoydDataError({
    category: "CustomDtoFailure",
    path,
    expected: plan.name,
    actual: plan.representation.name,
    custom: { code: cause.code, message: cause.message },
  });
}

function fields(plan: RecordPlan, step: Step, tag?: string) {
  const { value, path, direction, next } = step;
  const source = asObject(value, path);
  const result: Record<string, unknown> = Object.create(null);
  if (direction === "out") {
    if (plan.nominal && !sameNominal(typeOf(value), plan.id))
      mismatch(path, plan.name, value);
    if (tag !== undefined) result.$variant = tag;
  } else {
    for (const name of Object.keys(source)) {
      if (tag !== undefined && name === "$variant") continue;
      if (!plan.fields.some((field) => field.name === name))
        throw new VoydDataError({
          category: "UnknownField",
          path: fieldPath(path, name),
          expected: `a declared field of ${plan.name}`,
          actual: name,
        });
    }
  }

  for (const field of plan.fields) {
    const { name, type, optional } = field;
    const at = fieldPath(path, name);
    if (!Object.hasOwn(source, name)) {
      if (optional && direction === "in") {
        result[name] = variant("None");
        continue;
      }
      throw new VoydDataError({
        category: "MissingField",
        path: at,
        expected: type.name,
        actual: "absent",
      });
    }
    const item = property(source, name, at);
    if (optional && direction === "out") {
      const kind = typeOf(item).split("<", 1)[0];
      if (kind === "None") continue;
      if (kind !== "Some") mismatch(at, "Some or None", item);
      result[name] = next(type, asObject(item, at).value, at);
      continue;
    }
    const converted = next(type, item, at);
    result[name] = optional
      ? record(`Some<${type.id}>`, { value: converted })
      : converted;
  }
  // Populate a dictionary first so even "__proto__" is a data
  // property. No second copy is needed to apply the public prototype.
  return direction === "in"
    ? brand(result, plan.id)
    : Object.setPrototypeOf(result, Object.prototype);
}

function validString(value: unknown): value is string {
  return typeof value === "string" && !/[\ud800-\udfff]/u.test(value);
}

function scalar(type: Scalar, value: unknown, path: string): unknown {
  switch (type) {
    case "void":
      return value == null ? undefined : mismatch(path, type, value);
    case "bool":
      return typeof value === "boolean" ? value : mismatch(path, type, value);
    case "i32":
      // A JS caller can supply -0. Wasm integers have one zero.
      return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= -0x8000_0000 &&
        value <= 0x7fff_ffff
        ? value | 0
        : mismatch(path, type, value);
    case "u32":
      return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 0xffff_ffff
        ? value >>> 0
        : mismatch(path, type, value);
    case "u64":
    case "i64": {
      const integer =
        typeof value === "number" && Number.isSafeInteger(value)
          ? BigInt(value)
          : value;
      return typeof integer === "bigint" &&
        (type === "u64" ? BigInt.asUintN : BigInt.asIntN)(64, integer) ===
          integer
        ? integer
        : mismatch(path, type, value);
    }
    case "f32":
    case "f64":
      if (typeof value !== "number") mismatch(path, type, value);
      return type === "f32" ? Math.fround(value) : value;
    case "String":
      return validString(value) ? value : mismatch(path, type, value);
    case "Bytes":
      if (!ArrayBuffer.isView(value) || !(value instanceof Uint8Array))
        mismatch(path, type, value);
      // The typed-array constructor copies the view itself. Uint8Array.from
      // would instead call a caller-provided iterator on this boundary.
      try {
        return new Uint8Array(value);
      } catch (error) {
        // Transferring or resizing the backing buffer may invalidate a view.
        if (error instanceof TypeError)
          mismatch(path, "a readable Bytes view", value);
        throw error;
      }
  }
}

function sameNominal(tag: unknown, expected: string): boolean {
  if (tag === expected) return true;
  return (
    (tag === "Some" || tag === "Ok" || tag === "Err") &&
    expected.startsWith(tag + "<")
  );
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    mismatch(path, "record", value);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype)
    mismatch(path, "record", value);
  return value as Record<string, unknown>;
}

/** Never run a getter while decoding host input. */
function property(value: object, key: string, path: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !("value" in descriptor))
    mismatch(path, "a data property", value);
  return descriptor?.value;
}

function checkDepth(depth: number, path: string): void {
  if (depth > MAX_DATA_DEPTH)
    throw new VoydDataError({
      category: "LimitExceeded",
      path,
      expected: `at most ${MAX_DATA_DEPTH} levels of nested data`,
      actual: String(depth),
    });
}
