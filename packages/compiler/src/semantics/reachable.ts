import { visitTargets, visitWitnesses } from "./codegen-view/index.js";
import type { IR, ProgramCodegenView } from "./codegen-view/index.js";

/** Run after all bodies and dispatch tables have been checked. Stable ids and
 * source order let the emitter reuse every retained reference and span. */
export function selectReachable(view: ProgramCodegenView): ProgramCodegenView {
  const functions = new Map(view.functions.map((fn) => [fn.id, fn]));
  const live = new Set<string>();
  const mark = (id: string) => live.add(id);
  for (const fn of view.functions) {
    // The checker publishes selected native tests as entry points too.
    if (fn.exportNames.length || fn.exportedExternal) mark(fn.id);
  }

  // Reflection and runtime access can reach these without a source call.
  visitWitnesses(view.types, mark);

  // Set iteration includes ids appended while tracing, once per function.
  for (const id of live) {
    const fn = functions.get(id);
    if (fn) trace(fn.body, mark);
  }
  return { ...view, functions: view.functions.filter((fn) => live.has(fn.id)) };
}

function trace(body: IR, mark: (id: string) => void) {
  const pending = [body];
  while (pending.length) {
    const node = pending.pop()!;
    switch (node.kind) {
      case "literal":
      case "get":
      case "break":
      case "continue":
        break;
      case "while":
        pending.push(node.condition, node.body);
        break;
      case "if":
        pending.push(node.condition, node.yes, node.no);
        break;
      case "block":
        for (const item of node.items) pending.push(item);
        break;
      case "set":
      case "return":
      case "unary":
        pending.push(node.value);
        break;
      case "binary":
        pending.push(node.left, node.right);
        break;
      case "call":
        mark(node.target);
        pending.push(...node.args);
        break;
      case "runtime": {
        visitTargets(node.op, node.data, mark);
        pending.push(...node.args);
        break;
      }
    }
  }
}
