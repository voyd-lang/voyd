import type { IR } from "../../semantics/codegen-view/index.js";
import type { FlowBlock } from "./flow.js";

/** Propagate uses back to their nearest definitions, including loop edges.
 * The transfer is monotone, so revisiting a block is only necessary when
 * one of its successors discovers an additional live input. */
export function computeLiveSlots(blocks: FlowBlock[]) {
  const inputs = blocks.map(summarize);
  const predecessors = blocks.map((): number[] => []);
  inputs.forEach(({ successors }, i) => {
    for (const target of successors) predecessors[target].push(i);
  });
  const pending = new Set(inputs.map((_, i) => i).reverse());
  for (const id of pending) {
    pending.delete(id);
    for (const prev of predecessors[id]) {
      const { live, writes } = inputs[prev];
      const before = live.size;
      for (const slot of inputs[id].live) {
        if (!writes.has(slot)) live.add(slot);
      }
      if (live.size !== before) pending.add(prev);
    }
  }
  blocks.forEach((block, i) => {
    block.live = [...inputs[i].live].sort((a, b) => a - b);
  });
}

function summarize({ items, exit }: FlowBlock) {
  const live = new Set<number>();
  const writes = new Set<number>();
  const successors: number[] = [];

  // Normal form makes every slot assignment a top-level instruction.
  // A read in its RHS still denotes the previous value of the same slot.
  function read(node: IR): void {
    switch (node.kind) {
      case "literal":
        return;
      case "get":
        if (!writes.has(node.slot)) live.add(node.slot);
        return;
      case "unary":
        return read(node.value);
      case "binary":
        read(node.left);
        return read(node.right);
      case "call":
      case "runtime":
        return node.args.forEach(read);
      case "block":
        if (node.type === "never" && !node.items.length) return;
        break;
    }
    throw new Error("Unexpected nested " + node.kind + " in a flow block");
  }

  for (const item of items) {
    if (item.kind !== "set") read(item);
    else {
      read(item.value);
      writes.add(item.slot);
    }
  }
  switch (exit.kind) {
    case "branch":
      read(exit.condition);
      successors.push(exit.yes, exit.no);
      break;
    case "jump":
      successors.push(exit.to);
      break;
    case "return":
      read(exit.value);
      break;
    case "tail":
      read(exit.call);
      break;
    case "suspend":
      read(exit.call);
      if (exit.slot !== null) writes.add(exit.slot);
      successors.push(exit.next);
      break;
  }
  return { live, writes, successors };
}
