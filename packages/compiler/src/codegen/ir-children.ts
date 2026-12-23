import type { IR } from "../semantics/codegen-view/index.js";

// Share unchanged subtrees, including the entire input during inspection.
export function mapChildren(node: IR, visit: (child: IR) => IR): IR {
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
