import type {
  FunctionView,
  IR,
  ProgramCodegenView,
  Span,
  TypeId,
} from "../semantics/codegen-view/index.js";
import { mapChildren } from "./ir-children.js";

type RuntimeOp = Extract<IR, { kind: "runtime" }>;
type Assignment = Extract<IR, { kind: "set" }>;
type Functions = ReadonlyMap<string, FunctionView>;

/** Lower before continuation planning so any source, index or fallback that
 * suspends uses the same evaluation order and live-slot rules as ordinary IR. */
export function specializeCollections(
  view: ProgramCodegenView,
): ProgramCodegenView {
  const functions = new Map(view.functions.map((fn) => [fn.id, fn]));
  return {
    ...view,
    functions: view.functions.map((fn) =>
      new Collections(fn, functions, view.types).lower(),
    ),
  };
}

class Collections {
  private readonly locals: TypeId[];
  private uses?: Map<number, { reads: number; writes: number }>;

  constructor(
    private readonly fn: FunctionView,
    private readonly functions: Functions,
    private readonly types: ProgramCodegenView["types"],
  ) {
    this.locals = [...fn.locals];
  }

  lower(): FunctionView {
    const body = this.rewrite(this.fn.body);
    return body === this.fn.body
      ? this.fn
      : { ...this.fn, locals: this.locals, body };
  }

  private rewrite = (original: IR): IR => {
    const node = mapChildren(original, this.rewrite);
    if (node.kind !== "block" || node.items.length !== 2) return node;
    const [binding, next] = node.items;
    if (binding?.kind !== "set" || binding.type !== "void") return node;
    const items =
      next?.kind === "if"
        ? this.lookup(binding, next)
        : next?.kind === "while"
          ? this.loop(binding, next)
          : undefined;
    return items ? { ...node, items } : node;
  };

  private lookup(
    binding: Assignment,
    branch: Extract<IR, { kind: "if" }>,
  ): IR[] | undefined {
    const read = isOp(binding.value, "array_pop", 1)
      ? binding.value
      : getter(binding.value, this.functions);
    if (!read) return;
    const [source, index] = read.args;
    if (!source) return;
    const pop = read.op === "array_pop";
    const dict = read.op === "dict_get";
    if (
      pop ? source.type !== "$place" : !index || (!dict && index.type !== "i32")
    )
      return;
    const element = this.types[read.type]?.args?.[0];
    if (!element || element === "void" || element === "never") return;
    if (!pop && !dict && this.element(source.type) !== element) return;
    if (dict) {
      const t = this.types[source.type];
      if (t?.kind !== "builtin" || t.name !== "Dict" || t.args?.[1] !== element)
        return;
    }
    const test = variantTest(branch.condition, binding.slot);
    const missing = test === "None";
    if (!test || !this.types[read.type]?.variants?.includes(test)) return;
    if (!missing && this.types[test]?.name !== "Some") return;
    const success = this.payload(
      binding,
      element,
      missing ? branch.no : branch.yes,
    );
    if (!success) return;

    // Stage the owner and all operands once. The success arm consumes
    // the item (including the pop mutation) before the user's first action.
    const owner = this.save(source);
    const op = operationAt(read.span);
    const operand = this.save(
      pop
        ? op("read", "$array", [owner.get])
        : dict
          ? op("dict_index", "i32", [owner.get, index!])
          : index!,
    );
    const args = [owner.get, operand.get];
    let load: IR, condition: IR;
    if (pop) {
      load = op("array_take_last", element, args);
      condition = op("array_nonempty", "bool", [operand.get]);
    } else if (dict) {
      // The original probe runs once. Missing slots are encoded as the
      // complement of the insertion index, so slot zero is a valid hit.
      load = op("copy", element, [op("dict_item", element, args)]);
      condition = {
        kind: "binary",
        op: ">=",
        type: "bool",
        span: read.span,
        left: operand.get,
        right: { kind: "literal", type: "i32", value: 0, span: read.span },
      };
    } else {
      load = snapshotItem(element, args, read.span);
      condition = op("array_in_bounds", "bool", args);
    }
    const yes: IR = {
      kind: "block",
      type: success.type,
      span: success.span,
      items: [{ ...binding, value: load }, success],
    };
    return [
      owner.set,
      operand.set,
      { ...branch, condition, yes, no: missing ? branch.yes : branch.no },
    ];
  }

  private loop(
    binding: Assignment,
    loop: Extract<IR, { kind: "while" }>,
  ): IR[] | undefined {
    if (
      loop.condition.kind !== "literal" ||
      loop.condition.value !== true ||
      loop.body.kind !== "block"
    )
      return;
    const [item, done, ...body] = loop.body.items;
    if (
      item?.kind !== "set" ||
      item.type !== "void" ||
      done?.kind !== "if" ||
      done.yes.kind !== "break" ||
      done.no.kind !== "literal" ||
      done.no.type !== "void" ||
      variantTest(done.condition, item.slot) !== "None"
    )
      return;
    const source = traversal(binding, item.value, this.functions);
    if (!source || this.reads(binding.slot) !== 1) return;
    const element = this.element(source.type);
    if (!element) return;
    const rest = this.payload(item, element, { ...loop.body, items: body });
    if (rest?.kind !== "block") return;

    // The cursor never escapes. Snapshot once, fetch by value and advance
    // before running the user's body, including a possible continue or wait.
    const { span } = loop;
    const op = operationAt(span);
    const array = this.save(op("copy", source.type, [source]));
    const limit = this.save(op("array_len", "i32", [array.get]));
    const index = this.save({ kind: "literal", value: 0, type: "i32", span });
    const load = snapshotItem(element, [array.get, index.get], span);
    const advance: IR = {
      ...index.set,
      value: {
        kind: "binary",
        op: "+%",
        type: "i32",
        span,
        left: index.get,
        right: { kind: "literal", value: 1, type: "i32", span },
      },
    };
    const condition: IR = {
      kind: "binary",
      op: "<",
      type: "bool",
      span,
      left: index.get,
      right: limit.get,
    };
    const items = [{ ...item, value: load }, advance, ...rest.items];
    return [
      array.set,
      limit.set,
      index.set,
      { ...loop, condition, body: { ...rest, items } },
    ];
  }

  private element(type: TypeId): TypeId | undefined {
    const info = this.types[type];
    if (
      info?.kind !== "builtin" ||
      (info.name !== "Array" && info.name !== "FixedArray")
    )
      return;
    const item = info.args?.[0];
    return item === "void" || item === "never" ? undefined : item;
  }

  /** The only permitted reads of this slot are one variant test and direct
   * projections in the successful branch. Returning or passing the optional
   * itself, for example on a propagating '?' failure, keeps the full value. */
  private payload(
    binding: Assignment,
    element: TypeId,
    success: IR,
  ): IR | undefined {
    const { slot } = binding;
    const reads = this.reads(slot);
    if (reads === undefined) return;
    let remaining = reads - 1;
    function project(node: IR): IR {
      if (
        isOp(node, "field", 1) &&
        node.type === element &&
        node.data?.name === "value" &&
        readsSlot(node.args[0], slot)
      ) {
        remaining--;
        return { kind: "get", slot, type: element, span: node.span };
      }
      return mapChildren(node, project);
    }
    const result = project(success);
    if (remaining !== 0) return;
    this.locals[slot - this.fn.params.length] = element;
    return result;
  }

  private reads(slot: number) {
    if (slot < this.fn.params.length) return;
    this.uses ??= localUses(this.fn.body);
    const use = this.uses.get(slot);
    return use?.writes === 1 ? use.reads : undefined;
  }

  private save(value: IR): { set: Assignment; get: IR } {
    const { type, span } = value;
    const slot = this.fn.params.length + this.locals.push(type) - 1;
    return {
      set: { kind: "set", slot, value, type: "void", span },
      get: { kind: "get", slot, type, span },
    };
  }
}

/** A standard subscript can forward to the same intrinsic as a direct get.
 * Require the selected implementation to do exactly that, in argument order. */
function getter(node: IR, functions: Functions): RuntimeOp | undefined {
  const target = node.kind === "call" ? functions.get(node.target) : undefined;
  const read = target ? single(target.body) : node;
  if (
    !isOp(read, "array_get", 2) &&
    !isOp(read, "fixed_get", 2) &&
    !isOp(read, "dict_get", 2)
  )
    return;
  if (node.kind !== "call") return read;
  if (
    target?.params.length !== 2 ||
    node.args.length !== 2 ||
    target.effects.length ||
    read.type !== node.type ||
    !read.args.every(
      (arg, i) => readsSlot(arg, i) && arg.type === node.args[i]?.type,
    )
  )
    return;
  return { ...read, args: node.args, span: node.span };
}

/** Prove the resolved wrappers create and consume that exact built-in
 * cursor. An override, a saved iterator or a custom sequence stays generic. */
function traversal(
  binding: Assignment,
  next: IR,
  functions: Functions,
): IR | undefined {
  if (!isOp(binding.value, "cell", 1)) return;
  const call = binding.value.args[0];
  if (call?.kind !== "call" || call.args.length !== 1) return;
  const iter = functions.get(call.target);
  if (
    !iter ||
    iter.effects.length ||
    iter.params.length !== 1 ||
    iter.params[0] !== call.args[0]?.type
  )
    return;
  const trait = single(iter.body);
  if (!isOp(trait, "trait", 1)) return;
  const payload = trait.args[0]!;
  const cursor = single(isOp(payload, "copy", 1) ? payload.args[0]! : payload);
  if (!isOp(cursor, "iter", 1) || !readsSlot(cursor.args[0], 0)) return;
  if (
    !isOp(next, "dispatch", 1) ||
    next.data?.name !== "mutable" ||
    !readsSlot(next.args[0], binding.slot)
  )
    return;
  const witness = trait.data?.types?.[0] ?? cursor.type;
  const target = next.data.targets?.[witness];
  const method = target && functions.get(target);
  if (
    !method ||
    method.effects.length ||
    method.params.length !== 1 ||
    method.params[0] !== "$place" ||
    method.result !== next.type
  )
    return;
  const step = single(method.body);
  if (!isOp(step, "next", 1) || !readsSlot(step.args[0], 0)) return;
  return call.args[0];
}

function localUses(body: IR) {
  const uses = new Map<number, { reads: number; writes: number }>();
  function visit(node: IR): IR {
    if (node.kind === "get" || node.kind === "set") {
      const use = uses.get(node.slot) ?? { reads: 0, writes: 0 };
      if (node.kind === "get") use.reads++;
      else use.writes++;
      uses.set(node.slot, use);
    }
    return mapChildren(node, visit);
  }
  visit(body);
  return uses;
}

function variantTest(node: IR, slot: number) {
  if (isOp(node, "is", 1) && readsSlot(node.args[0], slot))
    return node.data?.name;
}

function single(node: IR): IR {
  return node.kind === "block" && node.items.length === 1
    ? node.items[0]!
    : node;
}

function isOp(node: IR, op: string, arity: number): node is RuntimeOp {
  return (
    node.kind === "runtime" && node.op === op && node.args.length === arity
  );
}

function readsSlot(node: IR | undefined, slot: number) {
  return node?.kind === "get" && node.slot === slot;
}

// Keep the slot's snapshot explicit. The ordinary copy analysis may elide
// it for a scalar or a closed nominal record with only scalar fields.
function snapshotItem(element: TypeId, args: IR[], span: Span): RuntimeOp {
  const op = operationAt(span);
  return op("copy", element, [op("array_item", element, args)]);
}

function operationAt(span: Span) {
  return (op: string, type: TypeId, args: IR[]): RuntimeOp => ({
    kind: "runtime",
    op,
    type,
    args,
    span,
  });
}
