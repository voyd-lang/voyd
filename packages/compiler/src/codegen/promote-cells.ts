import type {
  FunctionView,
  IR,
  TypeId,
} from "../semantics/codegen-view/index.js";

/** Only the identity of an unaliased cell can be erased. Its contents still
 * follow the original evaluation order and retain every explicit snapshot. */
export function promoteCells(fn: FunctionView): FunctionView {
  const cells = new Map<number, TypeId | undefined>();
  fn.locals.forEach((type, index) => {
    if (type === "$place") cells.set(fn.params.length + index, undefined);
  });
  if (!cells.size) return fn;

  // A candidate must have one declaration and every use of its address
  // must be a direct read or write. A loan, lens, capture by reference,
  // alias, or any unrecognized use removes the whole slot from consideration.
  function inspect(node: IR): IR {
    if (node.kind === "set" && cells.has(node.slot)) {
      inspect(node.value);
      const value = initializer(node);
      if (!value || cells.get(node.slot)) cells.delete(node.slot);
      else if (cells.has(node.slot)) cells.set(node.slot, value.type);
      return node;
    }
    if (node.kind === "runtime") {
      const [place, value] = node.args;
      const type = place?.kind === "get" && cells.get(place.slot);
      if (type) {
        if (node.op === "read" && node.args.length === 1 && node.type === type)
          return node;
        if (
          node.op === "write" &&
          node.args.length === 2 &&
          node.type === "void" &&
          value?.type === type
        ) {
          inspect(value);
          return node;
        }
      }
    }
    if (node.kind === "get") cells.delete(node.slot);
    return mapChildren(node, inspect);
  }
  inspect(fn.body);
  if (!cells.size) return fn;

  function rewrite(node: IR): IR {
    if (node.kind === "set" && cells.get(node.slot)) {
      return { ...node, value: rewrite(initializer(node)!) };
    }
    if (node.kind === "runtime") {
      const [place, value] = node.args;
      if (place?.kind === "get" && cells.get(place.slot)) {
        const { slot } = place;
        const { type, span } = node;
        return node.op === "read"
          ? { kind: "get", slot, type, span }
          : { kind: "set", slot, value: rewrite(value!), type, span };
      }
    }
    return mapChildren(node, rewrite);
  }

  const locals = fn.locals.map(
    (type, index) => cells.get(fn.params.length + index) ?? type,
  );
  return { ...fn, locals, body: rewrite(fn.body) };
}

function initializer(node: Extract<IR, { kind: "set" }>): IR | undefined {
  const cell = node.value;
  if (
    node.type !== "void" ||
    cell.kind !== "runtime" ||
    cell.op !== "cell" ||
    cell.type !== "$place" ||
    cell.args.length !== 1
  )
    return;
  const value = cell.args[0]!;
  return value.type === "never" || value.type === "$place" ? undefined : value;
}

// Share unchanged subtrees, including the entire input during inspection.
function mapChildren(node: IR, visit: (child: IR) => IR): IR {
  switch (node.kind) {
    case "literal":
    case "get":
    case "break":
    case "continue":
      return node;
    case "set":
    case "return":
    case "unary": {
      const value = visit(node.value);
      return value === node.value ? node : { ...node, value };
    }
    case "binary": {
      const left = visit(node.left);
      const right = visit(node.right);
      return left === node.left && right === node.right
        ? node
        : { ...node, left, right };
    }
    case "if": {
      const condition = visit(node.condition);
      const yes = visit(node.yes);
      const no = visit(node.no);
      if (condition === node.condition && yes === node.yes && no === node.no)
        return node;
      return { ...node, condition, yes, no };
    }
    case "while": {
      const condition = visit(node.condition);
      const body = visit(node.body);
      return condition === node.condition && body === node.body
        ? node
        : { ...node, condition, body };
    }
    case "block": {
      const items = mapItems(node.items, visit);
      return items === node.items ? node : { ...node, items };
    }
    case "call":
    case "runtime": {
      const args = mapItems(node.args, visit);
      return args === node.args ? node : { ...node, args };
    }
  }
}

function mapItems(items: IR[], visit: (child: IR) => IR): IR[] {
  let changed: IR[] | undefined;
  items.forEach((item, index) => {
    const next = visit(item);
    if (next !== item) {
      changed ??= items.slice();
      changed[index] = next;
    }
  });
  return changed ?? items;
}
