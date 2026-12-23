import type { Context } from "../contract.js";
import { brand, record, tuple, typeOf, variant } from "../values.js";
import { fieldPath, mismatch, VoydDataError } from "./errors.js";
import { jsonInput, jsonOutput } from "./json.js";
import { pack, unpack } from "./dynamic.js";
import { planFor, type Plan, type RecordPlan, type Scalar } from "./plan.js";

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

export const encodeValue = (
  ctx: Context,
  plan: Plan,
  input: { value: unknown; dynamic: boolean; json: boolean },
) => convert(ctx, { plan, ...input, path: "$", depth: 0, direction: "out" });

export function decodeValue(
  ctx: Context,
  plan: Plan,
  input: {
    value: unknown;
    ignoreUnknown: boolean;
    dynamic: boolean;
    json: boolean;
  },
) {
  if (plan.kind === "primitive" && plan.scalar === "void") {
    mismatch("$", "a value-bearing type", undefined);
  }
  return convert(ctx, {
    plan,
    ...input,
    path: "$",
    depth: 0,
    direction: "in",
  });
}

type Cursor = {
  plan: Plan;
  value: unknown;
  path: string;
  depth: number;
  direction: "in" | "out";
  ignoreUnknown?: boolean;
  dynamic?: boolean;
  json?: boolean;
};

type Step = Omit<Cursor, "plan" | "depth"> & {
  next: (plan: Plan, value: unknown, path?: string) => unknown;
};

/** One traversal serves typed host calls, dynamic values and codecs. Each
 * dynamic node is inspected before its children and constructed after them. */
function convert(ctx: Context, current: Cursor): unknown {
  const { plan, path, direction, depth, dynamic, json = false } = current;
  checkDepth(depth, path);
  const next = (type: Plan, input: unknown, at = path) =>
    convert(ctx, {
      ...current,
      plan: type,
      value: input,
      path: at,
      depth: plan.kind === "custom" ? depth : depth + 1,
    });
  const step = { ...current, next };
  if (plan.kind === "custom") return custom(ctx, plan, step);
  if (dynamic && direction === "in") {
    step.value = unpack(plan, current.value, { path, json });
  }
  const converted = visit(plan, step);
  return dynamic && direction === "out"
    ? pack(plan, converted, json)
    : converted;
}

function visit(plan: Exclude<Plan, { kind: "custom" }>, step: Step) {
  switch (plan.kind) {
    case "primitive": {
      const { json, direction, path, value } = step;
      const raw =
        json && direction === "in"
          ? jsonInput(plan.scalar, value, path)
          : value;
      const checked = scalar(plan.scalar, raw, path);
      return json && direction === "out" ? jsonOutput(checked, path) : checked;
    }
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
  const { value, path, direction, ignoreUnknown, next } = step;
  const source = asObject(value, path);
  const result: Record<string, unknown> = Object.create(null);
  if (direction === "out") {
    if (plan.nominal && !sameNominal(typeOf(value), plan.id))
      mismatch(path, plan.name, value);
    if (tag !== undefined) result.$variant = tag;
  } else if (!ignoreUnknown) {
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
  return direction === "in" ? record(plan.id, result) : { ...result };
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
    case "i64": {
      const integer =
        typeof value === "number" && Number.isSafeInteger(value)
          ? BigInt(value)
          : value;
      return typeof integer === "bigint" &&
        BigInt.asIntN(64, integer) === integer
        ? integer
        : mismatch(path, type, value);
    }
    case "f32":
    case "f64":
      if (typeof value !== "number") mismatch(path, type, value);
      return type === "f32" ? Math.fround(value) : value;
    case "String":
      return typeof value === "string" && !/[\ud800-\udfff]/u.test(value)
        ? value
        : mismatch(path, type, value);
    case "Bytes":
      return value instanceof Uint8Array
        ? Uint8Array.from(value)
        : mismatch(path, type, value);
  }
}

function sameNominal(tag: unknown, expected: string): boolean {
  if (tag === expected) return true;
  return (
    (tag === "Some" || tag === "Ok" || tag === "Err") &&
    expected.startsWith(tag + "<")
  );
}

export function asObject(
  value: unknown,
  path: string,
): Record<string, unknown> {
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

export function checkDepth(depth: number, path: string): void {
  if (depth > 128)
    throw new VoydDataError({
      category: "LimitExceeded",
      path,
      expected: "at most 128 levels of nested data",
      actual: String(depth),
    });
}
