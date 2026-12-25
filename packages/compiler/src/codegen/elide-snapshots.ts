import type {
  FunctionView,
  IR,
  ProgramCodegenView,
} from "../semantics/codegen-view/index.js";
import { mapChildren } from "./ir-children.js";

type Flow = { inputs: Flow[] };
const flow = (): Flow => ({ inputs: [] });

/** A snapshot can be replaced by a borrow only if the source is stable AND
 * no consumer retains it. Follow immutable slots and direct parameters
 * backwards from stores, returns and unknown users. Cycles of read-only
 * calls (including recursion) need no special depth bound. */
export function elideSnapshots(view: ProgramCodegenView): ProgramCodegenView {
  const slots = new Map(
    view.functions.map((fn) => [fn.id, [...fn.params, ...fn.locals].map(flow)]),
  );
  const escapes = flow();
  const copies = new WeakMap<IR, Flow>();
  const context = { slots, escapes, copies, types: view.types };
  for (const fn of view.functions) inspect(fn, context);

  const retained = new Set<Flow>();
  const pending = [escapes];
  while (pending.length) {
    const current = pending.pop()!;
    if (retained.has(current)) continue;
    retained.add(current);
    for (const input of current.inputs) pending.push(input);
  }

  function rewrite(node: IR): IR {
    const copy = copies.get(node);
    if (copy && !retained.has(copy) && node.kind === "runtime")
      return rewrite(node.args[0]!);
    return mapChildren(node, rewrite);
  }
  return {
    ...view,
    functions: view.functions.map((fn) => {
      const body = rewrite(fn.body);
      return body === fn.body ? fn : { ...fn, body };
    }),
  };
}

type Context = {
  slots: ReadonlyMap<string, Flow[]>;
  escapes: Flow;
  copies: WeakMap<IR, Flow>;
  types: ProgramCodegenView["types"];
};

// These operations inspect their receiver. Optional getters already take
// an independent snapshot of the element at the extraction boundary.
const observers = new Set([
  "is",
  "array_len",
  "array_get",
  "array_at",
  "array_slice",
  "fixed_new",
  "fixed_copy",
  // A lowered array_item has its own element snapshot. Returning an element
  // cannot expose the enclosing array's backing store.
  "array_item",
  "fixed_get",
  "array_in_bounds",
  "dict_len",
  "dict_get",
  "dict_keys",
  "dict_values",
  "dict_vacant",
  "dict_contains",
  "set_len",
  "set_contains",
  "deque_len",
  "deque_front",
  "deque_back",
  "bytes_len",
  "bytes_at",
  "byte_buffer_len",
  "string_byte_len",
]);

function inspect(fn: FunctionView, { slots, escapes, copies, types }: Context) {
  const own = slots.get(fn.id)!;
  const observed = flow();
  const initializers = new Map<number, IR | undefined>();
  const candidates: Extract<IR, { kind: "runtime" }>[] = [];
  const retain = (node: IR) => visit(node, escapes);

  function visit(node: IR, sink: Flow): IR {
    switch (node.kind) {
      case "get":
        sink.inputs.push(own[node.slot]!);
        break;
      case "set":
        initializers.set(
          node.slot,
          initializers.has(node.slot) ? undefined : node.value,
        );
        visit(node.value, own[node.slot]!);
        break;
      case "block":
        node.items.forEach((item, i) =>
          visit(item, i === node.items.length - 1 ? sink : observed),
        );
        break;
      case "if":
        visit(node.condition, observed);
        visit(node.yes, sink);
        visit(node.no, sink);
        break;
      case "call": {
        const params = slots.get(node.target);
        node.args.forEach((arg, i) => visit(arg, params?.[i] ?? escapes));
        break;
      }
      case "runtime": {
        const [source, ...rest] = node.args;
        if (!source) break;
        if (node.op === "copy" && node.type === source.type) {
          const copy = copies.get(node) ?? flow();
          copies.set(node, copy);
          candidates.push(node);
          sink.inputs.push(copy);
          visit(source, copy);
        } else if (node.op === "field") {
          visit(
            source,
            types[node.type]?.kind === "primitive" ? observed : sink,
          );
        } else {
          visit(source, observers.has(node.op) ? observed : escapes);
        }
        rest.forEach(retain);
        break;
      }
      default:
        mapChildren(node, retain);
    }
    return node;
  }
  visit(fn.body, escapes);

  // Ordinary parameters are protected at the call boundary. A local bound
  // by copy is stable too: either the copy stays or its own source is stable.
  // Never borrow through a writable place, even for a read-only callee:
  // another argument, callback or suspended computation could change it.
  const stable = new Map<number, boolean>();
  function immutable(node: IR): boolean {
    if (node.type === "never") return true;
    if (node.kind === "if") return immutable(node.yes) && immutable(node.no);
    if (node.kind === "block") {
      const last = node.items.at(-1);
      return !!last && immutable(last);
    }
    if (node.kind === "get") {
      if (node.type === "$place") return false;
      if (node.slot < fn.params.length) return true;
      if (!stable.has(node.slot)) {
        stable.set(node.slot, false);
        const init = initializers.get(node.slot);
        if (init) stable.set(node.slot, immutable(init));
      }
      return stable.get(node.slot)!;
    }
    if (node.kind !== "runtime") return false;
    return (
      node.op === "copy" ||
      ((node.op === "field" || node.op === "array_item") &&
        immutable(node.args[0]!))
    );
  }
  for (const node of candidates)
    if (!immutable(node.args[0]!)) escapes.inputs.push(copies.get(node)!);
}
