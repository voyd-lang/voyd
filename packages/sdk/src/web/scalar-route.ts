import {
  CancelledRunError,
  type RequestCallback,
  type RequestScope,
  type ScalarCallback,
  type ScalarSlot,
} from "@voyd-lang/js-host";
import type { Plan, RecordPlan } from "@voyd-lang/js-host/data.js";
import { MAX_DATA_DEPTH } from "@voyd-lang/lib/data-plan.js";
import { numberReader } from "./decoder.js";
import type { BodyInput } from "./request.js";
import { jsonReply, type Reply } from "./response.js";
import { prepareScalarBody } from "./scalar-body.js";

export type ScalarRoute = (
  segments: string[],
  target: string,
  queryAt: number,
) => Reply | undefined;

type RouteSchema = {
  request?: RecordPlan;
  payload: Plan;
  positions: ReadonlyMap<string, number>;
  stats: { callbacks: number };
};

export type RequestRoute = (input: {
  segments: string[];
  input: BodyInput;
  scope: RequestScope;
}) => Promise<Reply | undefined>;

export function prepareRequestRoute({
  callback,
  request,
  payload,
  positions,
  stats,
}: RouteSchema & { callback: RequestCallback }): RequestRoute | undefined {
  const body = request?.fields.find((field) => field.name === "body");
  const read = body && prepareScalarBody(callback, body.type);
  if (body ? body.optional || !read : callback.arrays.length) return;
  const decode = prepareInputs(callback.inputs, request, positions);
  if (!decode) return;
  const encode = prepareOutput(callback.results, payload);
  if (!encode) return;
  return async ({ segments, input, scope }) => {
    if (scope.lifetime.aborted || scope.grants.signal?.aborted) return;
    const target = input.request.url ?? "/";
    const args = decode(segments, target, target.indexOf("?"));
    if (!args) return;
    let arrays: number[][] | undefined;
    if (read) {
      try {
        arrays = await read(input, args);
      } finally {
        // As in the ordinary task, cancellation wins over a decoder error.
        checkGrant(scope.grants.signal);
      }
      if (!arrays || scope.lifetime.aborted) return;
    }
    stats.callbacks++;
    const result = callback.invoke(scope, args, arrays);
    return encode(Array.isArray(result) ? result : await result);
  };
}

function checkGrant(signal?: AbortSignal) {
  if (signal?.aborted) throw new CancelledRunError(signal.reason);
}

/** The host certifies the callback. Independently bind the public route schemas
 * by name, since a canonical type need not use the declaration's field order. */
export function prepareScalarRoute({
  callback,
  request,
  payload,
  positions,
  stats,
}: RouteSchema & { callback: ScalarCallback }): ScalarRoute | undefined {
  const decode = prepareInputs(callback.inputs, request, positions);
  if (!decode) return;
  const encode = prepareOutput(callback.results, payload);
  if (!encode) return;
  return (segments, target, queryAt) => {
    const args = decode(segments, target, queryAt);
    if (!args) return;
    // Only a miss before this point can fall back. Never retry a panic or an
    // invalid response, even if execution also modified a captured Ref.
    stats.callbacks++;
    return encode(callback.invoke(args));
  };
}

type Input = { slot: number; read(text: string): number | undefined };

function prepareInputs(
  slots: readonly ScalarSlot[],
  request: RecordPlan | undefined,
  positions: ReadonlyMap<string, number>,
) {
  const params: (Input & { index: number })[] = [];
  const query: (Input & { prefix: string })[] = [];
  for (const group of request?.fields ?? []) {
    if (group.name === "body") continue;
    if (group.optional || group.type.kind !== "record") return;
    if (group.name !== "params" && group.name !== "query") return;
    for (const field of group.type.fields) {
      if (field.optional || field.type.kind !== "primitive") return;
      const slot = slotFor(slots, [group.name, field.name], field.type.scalar);
      if (slot === -1) return;
      const read = inputReader(slots[slot].type);
      if (group.name === "params") {
        const index = positions.get(field.name);
        if (index === undefined) return;
        params.push({ slot, read, index });
      } else {
        if (/[&=+%]/.test(field.name)) return;
        query.push({ slot, read, prefix: field.name + "=" });
      }
    }
  }
  if (
    params.length + query.length !==
    slots.filter((slot) => slot.path[0] !== "body").length
  )
    return;

  // Recognize only the declared key sequence. Reordered, escaped, duplicate,
  // missing or unknown fields retain the general reader's exact diagnostics.
  return (segments: string[], target: string, queryAt: number) => {
    if ((queryAt === -1) !== (query.length === 0)) return;
    const args = new Array<number>(slots.length);
    for (const { slot, index, read } of params) {
      const n = read(segments[index]);
      if (n === undefined) return;
      args[slot] = n;
    }
    if (queryAt === -1) return args;
    // A literal + in a query is a space, even in a numeric exponent.
    if (target.includes("+", queryAt)) return;
    let start = queryAt + 1;
    for (const { slot, prefix, read } of query) {
      if (!target.startsWith(prefix, start)) return;
      start += prefix.length;
      const amp = target.indexOf("&", start);
      const end = amp === -1 ? target.length : amp;
      const n = read(target.slice(start, end));
      if (n === undefined) return;
      args[slot] = n;
      start = end + 1;
    }
    return start === target.length + 1 ? args : undefined;
  };
}

function inputReader(type: ScalarSlot["type"]) {
  const read = numberReader(type);
  if (type !== "i32") return read;
  return (text: string) => {
    const n = read(text);
    return n !== undefined && (n | 0) === n ? n | 0 : undefined;
  };
}

type Project = (values: readonly number[]) => unknown;

function prepareOutput(slots: readonly ScalarSlot[], payload: Plan) {
  const status = slotFor(slots, ["status"], "i32");
  if (status === -1) return;
  let fields = 1;
  function project(plan: Plan, path: string[]): Project | undefined {
    if (path.length > MAX_DATA_DEPTH) return;
    if (plan.kind === "primitive") {
      const slot = slotFor(slots, path, plan.scalar);
      if (slot === -1) return;
      fields++;
      return plan.scalar === "bool"
        ? (values) => Boolean(values[slot])
        : (values) => values[slot];
    }
    if (plan.kind !== "record") return;
    const members: { name: string; read: Project }[] = [];
    for (const field of plan.fields) {
      if (field.optional || field.name === "__proto__") return;
      const read = project(field.type, [...path, field.name]);
      if (!read) return;
      members.push({ name: field.name, read });
    }
    return (values) => {
      const result: Record<string, unknown> = {};
      for (const { name, read } of members) result[name] = read(values);
      return result;
    };
  }
  const read = project(payload, ["value"]);
  if (!read || fields !== slots.length) return;
  // Floats can be non-finite. Keep the host's JSON error policy for them.
  const encode = slots.every(({ type }) => type === "i32" || type === "bool")
    ? JSON.stringify
    : undefined;
  return (values: readonly number[]) =>
    jsonReply(read(values), values[status], encode);
}

function slotFor(slots: readonly ScalarSlot[], path: string[], type: string) {
  return slots.findIndex(
    (slot) =>
      slot.type === type &&
      slot.path.length === path.length &&
      slot.path.every((name, i) => name === path[i]),
  );
}
