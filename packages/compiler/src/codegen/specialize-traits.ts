import type {
  FunctionView,
  IR,
  ProgramCodegenView,
  TypeId,
} from "../semantics/codegen-view/index.js";
import { mapChildren } from "./ir-children.js";

type RuntimeCall = Extract<IR, { kind: "runtime" }>;

/** Turn a proven witness edge into a normal call before choosing the
 * continuation convention. Keep the original value and its snapshots so
 * projected fields, aliases and other calls still see the same wrapper. */
export function specializeTraits(view: ProgramCodegenView): ProgramCodegenView {
  const targets = new Map(view.functions.map((fn) => [fn.id, fn]));
  return {
    ...view,
    functions: view.functions.map((fn) => specialize(fn, targets)),
  };
}

function specialize(
  fn: FunctionView,
  targets: ReadonlyMap<string, FunctionView>,
) {
  let witnesses: ReadonlyMap<number, TypeId> | undefined;
  const extra: TypeId[] = [];
  const reserve = (type: TypeId) =>
    fn.params.length + fn.locals.length + extra.push(type) - 1;
  function rewrite(original: IR): IR {
    const node = mapChildren(original, rewrite);
    // A mutable dispatch reads the current place after argument evaluation.
    // Its lens must preserve every witness during a replacement.
    if (
      node.kind !== "runtime" ||
      node.op !== "dispatch" ||
      node.data?.name !== "value" ||
      !node.data.targets
    )
      return node;
    const [receiver] = node.args;
    if (!receiver || receiver.type === "$place") return node;
    witnesses ??= localWitnesses(fn);
    const outer = outerWitness(receiver, witnesses);
    const table = node.data.targets;
    const known = outer && Object.hasOwn(table, outer) ? outer : undefined;
    const witness = known ?? singleWitness(table);
    if (!witness) return node;
    const target = targets.get(table[witness]!);
    if (
      !target ||
      target.result !== node.type ||
      target.params.length !== node.args.length ||
      target.params[0] !== witness ||
      node.args.some((arg, i) => i > 0 && arg.type !== target.params[i])
    )
      return node;
    return directCall(node, target, { search: !known, reserve });
  }
  const body = rewrite(fn.body);
  return body === fn.body
    ? fn
    : { ...fn, body, locals: fn.locals.concat(extra) };
}

function directCall(
  node: RuntimeCall,
  target: FunctionView,
  { search, reserve }: { search: boolean; reserve: (type: TypeId) => number },
): IR {
  const { span, type } = node;
  const args = node.args.slice();
  const items: IR[] = [];
  // The original resolver runs after all arguments, including any waits.
  // A failed witness check at a raw entry must not skip those effects.
  if (
    search &&
    args.some((arg, i) => i > 0 && arg.kind !== "get" && arg.kind !== "literal")
  ) {
    args.forEach((arg, i) => {
      const slot = reserve(arg.type);
      items.push({
        kind: "set",
        type: "void",
        span: arg.span,
        slot,
        value: arg,
      });
      args[i] = { kind: "get", type: arg.type, span: arg.span, slot };
    });
  }
  // A singleton table determines the method, but the matching wrapper
  // can be inside another trait. Only a known outer layer skips the search.
  const witness = target.params[0]!;
  args[0] = {
    kind: "runtime",
    op: "trait_receiver",
    args: [args[0]!],
    type: witness,
    span,
    data: search ? { types: [witness] } : undefined,
  };
  const call: IR = { kind: "call", target: target.id, args, span, type };
  return items.length
    ? { kind: "block", items: [...items, call], type, span }
    : call;
}

function singleWitness(table: Record<string, string>) {
  const keys = Object.keys(table);
  return keys.length === 1 ? keys[0] : undefined;
}

/** Follow only immutable value aliases. Collect all writes before using
 * any definition, then propagate in evaluation order, without chasing
 * recursive or forward references through the slot graph. */
function localWitnesses(fn: FunctionView) {
  const definitions = new Map<number, IR | undefined>();
  function collect(node: IR): IR {
    mapChildren(node, collect);
    if (node.kind === "set" && node.slot >= fn.params.length) {
      const { slot, value } = node;
      definitions.set(slot, definitions.has(slot) ? undefined : value);
    }
    return node;
  }
  collect(fn.body);
  const witnesses = new Map<number, TypeId>();
  for (const [slot, value] of definitions) {
    const witness = outerWitness(value, witnesses);
    if (witness) witnesses.set(slot, witness);
  }
  return witnesses;
}

function outerWitness(
  node: IR | undefined,
  locals: ReadonlyMap<number, TypeId>,
): TypeId | undefined {
  switch (node?.kind) {
    case "get":
      return locals.get(node.slot);
    case "block":
      return outerWitness(node.items.at(-1), locals);
    case "if": {
      const yes = outerWitness(node.yes, locals);
      return yes && yes === outerWitness(node.no, locals) ? yes : undefined;
    }
    case "runtime":
      if (node.op === "copy") return outerWitness(node.args[0], locals);
      if (node.op === "trait")
        return node.data?.types?.[0] ?? node.args[0]?.type;
  }
}
