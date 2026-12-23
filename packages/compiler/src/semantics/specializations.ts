import type { FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Signature } from "./catalog.js";
import { ExpansionGraph } from "./declarations/bounds.js";
import type { Ty } from "./types.js";

/** A recursive call at an already checked specialization reuses its Wasm
 * target. When a call returns to its declaration under a new substitution,
 * inspect how its original parameters flowed along the entire cycle. */
export class Specializations {
  private readonly active = new Map<FnDecl, Ty[][]>();

  check<T>(sig: Signature, run: () => T): T {
    const { decl, module, env } = sig;
    if (!env.size) return run();
    const stack = this.active.get(decl) ?? [];
    const args = [...env.values()];
    const symbolic = stack.find((frame) =>
      frame.every((t) => t.kind === "param"),
    );
    if (symbolic) {
      const flow = new ExpansionGraph();
      const ref = { decl, module, id: module.name + "#" + decl.span.start };
      flow.edge(
        { ref, args: symbolic },
        { ref, args, span: decl.nameSpan ?? decl.span },
      );
      flow.check("function");
    }
    // A concrete overload can select new targets that are absent from the
    // generic body. Bound only simultaneous, distinct instances of one body.
    if (stack.length >= 32)
      fail(
        decl.nameSpan ?? decl.span,
        "Recursive specialization of " +
          decl.name +
          " exceeds 32 nested instances",
      );
    stack.push(args);
    this.active.set(decl, stack);
    try {
      return run();
    } finally {
      stack.pop();
      if (!stack.length) this.active.delete(decl);
    }
  }
}
