import { CallGraph } from "./call-graph.js";
import type { FunctionView, IR } from "../../semantics/codegen-view/index.js";
import { mapChildren } from "../ir-children.js";

type RuntimeCall = Extract<IR, { kind: "runtime" }>;

/** A closed outward effect row can still contain a prompt or call a
 * suspending closure. Propagate control transfers across the actual direct,
 * witness and first-class edges before choosing calling conventions. */
export function analyzeSuspension(functions: readonly FunctionView[]) {
  const graph = new CallGraph();
  const arities = new Map(functions.map((fn) => [fn.id, fn.params.length]));
  for (const fn of functions) {
    function inspect(node: IR): IR {
      if (node.kind === "call") graph.edge(fn.id, node.target);
      if (node.kind === "runtime") {
        switch (node.op) {
          case "dispatch":
            for (const target of Object.values(node.data?.targets ?? {}))
              graph.dispatch(fn.id, target);
            break;
          case "invoke":
            graph.dispatch(fn.id, node.args.length - 1);
            break;
          case "closure": {
            // A closure can be forwarded or widened to a different row.
            // Its explicit arity excludes the captured leading arguments.
            const id = node.data?.name;
            const arity = id === undefined ? undefined : arities.get(id);
            if (id && arity !== undefined)
              graph.edge(arity - node.args.length, id);
            break;
          }
          default:
            if (isControl(node)) graph.transfer(fn.id);
        }
      }
      return mapChildren(node, inspect);
    }
    inspect(fn.body);
  }
  const resumable = graph.solve();
  const suspends = (node: IR) => {
    if (node.kind === "call") return resumable.has(node.target);
    if (node.kind !== "runtime") return false;
    if (node.op === "invoke") return resumable.has(node.args.length - 1);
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

// Constants and Ref updates can run handlers internally. Their guarded
// callbacks must complete on the current turn, so the enclosing function
// never has to save its own locals for these operations.
const control = new Set(["perform", "prompt", "resume", "with", "escape"]);
const isControl = (node: RuntimeCall) =>
  node.op === "external"
    ? !!node.data?.operation?.effects?.length
    : control.has(node.op) || platformOperation(node.op);
