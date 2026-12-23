import type { FunctionView, IR } from "../../semantics/codegen-view/index.js";
import { mapChildren } from "../ir-children.js";

/** Lowering cares about control transfers *inside* a function. A closed
 * outward effect row can still contain a local prompt, or call a closure
 * whose result needs a continuation. Propagate direct and witness edges
 * through recursion before choosing calling conventions. */
export function analyzeSuspension(functions: readonly FunctionView[]) {
  const callers = new Map<string, Set<string>>();
  const resumable = new Set<string>();

  for (const fn of functions) {
    function edge(target: string) {
      const group = callers.get(target) ?? new Set<string>();
      group.add(fn.id);
      callers.set(target, group);
    }
    function inspect(node: IR): IR {
      if (node.kind === "call") edge(node.target);
      if (node.kind === "runtime") {
        if (node.op === "dispatch")
          Object.values(node.data?.targets ?? {}).forEach(edge);
        else if (isControl(node)) resumable.add(fn.id);
      }
      return mapChildren(node, inspect);
    }
    inspect(fn.body);
  }
  for (const id of resumable) {
    for (const caller of callers.get(id) ?? []) resumable.add(caller);
  }
  const suspends = (node: IR) => {
    if (node.kind === "call") return resumable.has(node.target);
    if (node.kind !== "runtime") return false;
    if (node.op === "dispatch")
      return Object.values(node.data?.targets ?? {}).some((id) =>
        resumable.has(id),
      );
    return isControl(node);
  };
  return { resumable, suspends };
}

/** Platform operations leave the instance as requests. All other control
 * operations stay in Wasm, including a locally handled perform or resume. */
export const platformOperation = (op: string) =>
  op === "external" || op.startsWith("task_") || op.startsWith("web_");

const control = new Set([
  "perform",
  "prompt",
  "resume",
  "invoke",
  "with",
  "constant",
  "escape",
  "ref_update",
  "ref_try_update",
]);
const isControl = (node: Extract<IR, { kind: "runtime" }>) =>
  node.op === "external"
    ? !!node.data?.operation?.effects?.length
    : control.has(node.op) || platformOperation(node.op);
