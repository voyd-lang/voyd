import { CallGraph } from "./call-graph.js";
import type {
  Artifact,
  FunctionView,
  IR,
} from "../../semantics/codegen-view/index.js";
import { mapChildren } from "../ir-children.js";

type RuntimeCall = Extract<IR, { kind: "runtime" }>;

/** A closed outward effect row can still contain a prompt or call a
 * suspending closure. Propagate control transfers across the actual direct,
 * witness and first-class edges before choosing calling conventions. */
export function analyzeSuspension(
  functions: readonly FunctionView[],
  types?: Artifact["types"],
) {
  const graph = new CallGraph();
  const callbacks: CallbackEdge[] = [];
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
            callbacks.push({
              caller: fn.id,
              type: node.args[0]?.type,
              arity: node.args.length - 1,
            });
            break;
          case "closure": {
            // A closure can be forwarded or widened to a different row.
            // Its explicit arity excludes the captured leading arguments.
            const id = node.data?.name;
            const arity = id === undefined ? undefined : arities.get(id);
            if (id && arity !== undefined)
              callbacks.push({
                target: id,
                type: node.type,
                arity: arity - node.args.length,
              });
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
  const family = connectCallbacks(graph, callbacks, types);
  const resumable = graph.solve();
  const suspends = (node: IR) => {
    if (node.kind === "call") return resumable.has(node.target);
    if (node.kind !== "runtime") return false;
    if (node.op === "invoke")
      return resumable.has(family(node.args[0]?.type, node.args.length - 1));
    if (node.op === "dispatch")
      return Object.values(node.data?.targets ?? {}).some((id) =>
        resumable.has(id),
      );
    return isControl(node);
  };
  return { resumable, suspends };
}

type CallbackEdge = { type?: string; arity: number } & (
  | { caller: string }
  | { target: string }
);

/** Function inputs are invariant. Results can widen, and an open effect row
 * can close during forwarding. Use only the declared input types, never the
 * argument expressions (which may carry wider records). If even one site
 * lacks a complete signature, keep its entire arity together. */
function connectCallbacks(
  graph: CallGraph,
  edges: CallbackEdge[],
  types?: Artifact["types"],
) {
  const erased = new Set<number>();
  const signatures = new Map<string, number>();
  const groups = new Map<string, number>();
  if (types) {
    for (const { type, arity } of edges) {
      const info = type ? types[type] : undefined;
      if (!type || info?.kind !== "fn" || info.args?.length !== arity + 1) {
        erased.add(arity);
        continue;
      }
      if (groups.has(type)) continue;
      const key = JSON.stringify(info.args.slice(0, arity));
      // Nonnegative vertices are reserved for the arity fallback.
      const group = signatures.get(key) ?? -(signatures.size + 1);
      signatures.set(key, group);
      groups.set(type, group);
    }
  }
  const family = (type: string | undefined, arity: number) =>
    type && !erased.has(arity) ? (groups.get(type) ?? arity) : arity;
  for (const edge of edges) {
    const group = family(edge.type, edge.arity);
    if ("caller" in edge) graph.dispatch(edge.caller, group);
    else graph.edge(group, edge.target);
  }
  return family;
}

/** Platform operations leave the instance as requests. All other control
 * operations stay in Wasm, including a locally handled perform or resume. */
export const platformOperation = (op: string) =>
  op === "external" || op.startsWith("task_") || op.startsWith("web_");

// Constants, Ref updates and collection edits can run handlers internally. Their guarded
// callbacks must complete on the current turn, so the enclosing function
// never has to save its own locals for these operations.
const control = new Set(["perform", "prompt", "resume", "with", "escape"]);
const isControl = (node: RuntimeCall) =>
  node.op === "external"
    ? !!node.data?.operation?.effects?.length
    : control.has(node.op) || platformOperation(node.op);
