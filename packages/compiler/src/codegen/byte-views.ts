import binaryen from "binaryen";
import type { FunctionView, IR } from "../semantics/codegen-view/index.js";
import { mapChildren } from "./ir-children.js";

/** An immutable Bytes local can keep its backing array, offset and length in
 * Wasm locals. Require one defining store and only direct reads. A store in
 * a loop refreshes all three lanes on every iteration. Never cache a byte:
 * hosts can still write through the original packed array. */
export function planByteViews(
  fn: FunctionView,
  mod: binaryen.Module,
): ByteViews | undefined {
  if (!fn.locals.includes("Bytes")) return;
  const candidates = new Map<number, { assigned: boolean; reads: number }>();
  fn.locals.forEach((type, i) => {
    if (type === "Bytes")
      candidates.set(fn.params.length + i, { assigned: false, reads: 0 });
  });

  function visit(node: IR): IR {
    if (!candidates.size) return node;
    if (node.kind === "set" && candidates.has(node.slot)) {
      visit(node.value);
      const local = candidates.get(node.slot);
      if (local) {
        if (
          local.assigned ||
          node.type !== "void" ||
          node.value.type !== "Bytes"
        )
          candidates.delete(node.slot);
        else local.assigned = true;
      }
      return node;
    }
    if (
      node.kind === "runtime" &&
      (node.op === "bytes_at" || node.op === "bytes_len")
    ) {
      const receiver = node.args[0];
      if (receiver?.kind === "get" && receiver.type === "Bytes") {
        const local = candidates.get(receiver.slot);
        if (local?.assigned) {
          local.reads++;
          if (node.args[1]) visit(node.args[1]);
          return node;
        }
      }
    }
    // Any other use needs the original tagged object.
    if (node.kind === "get") candidates.delete(node.slot);
    return mapChildren(node, visit);
  }

  visit(fn.body);
  const slots = new Set<number>();
  for (const [slot, local] of candidates) if (local.reads >= 2) slots.add(slot);
  if (!slots.size) return;
  const type = binaryen.getFunctionInfo(mod.getFunction("bytes.view")).results;
  return { slots, type };
}

export type ByteViews = { slots: ReadonlySet<number>; type: binaryen.Type };
