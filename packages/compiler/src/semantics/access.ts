import { fail, type Span } from "../source.js";
import type { BoundModule } from "./modules.js";
import type { Candidate } from "./catalog.js";
import type { Body } from "./body.js";
import type { Checked } from "./check.js";
import type { Mask } from "./requirements.js";
import type { Ty } from "./types.js";

export type Access = { root: string; path: string; span: Span };
export type Loan = {
  declaration: Span;
  path: string;
  canRequest: (trait: string, operation: string) => boolean;
};

/** A field loan excludes its ancestors and descendants. A sibling field
 * remains independently accessible, including while an operation waits. */
export const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + ".") || b.startsWith(a + ".");
export const segment = (name: string) =>
  name.replaceAll("%", "%25").replaceAll(".", "%2e");

export const rootName = (path: string) =>
  path.split(".")[0]!.replaceAll("%2e", ".").replaceAll("%25", "%");

export function lend(
  b: Body,
  paths: string[],
  source: { fn?: Checked; row?: Ty[]; operation?: string },
) {
  for (const path of paths) {
    const root = rootName(path);
    const decl = b.locals.get(root)?.span;
    if (!decl) continue;
    b.writePath(path);
    b.loans.push({
      declaration: decl,
      path,
      canRequest: (trait, id) =>
        source.operation
          ? source.operation === id
          : !!source.row?.some((t) => t.id === trait) ||
            (!!source.fn && b.world.rows.requests(source.fn, trait, id)),
    });
  }
}

export function forwardLoans(b: Body, loans: Loan[], mask: Mask) {
  for (const loan of loans)
    b.loans.push({
      ...loan,
      canRequest(trait, id) {
        const excluded = mask.get(trait);
        return (
          excluded !== "all" && !excluded?.has(id) && loan.canRequest(trait, id)
        );
      },
    });
}

type ClauseAccess = {
  loans: Loan[];
  uses: Access[];
  trait: string;
  operation: string;
};
export function checkConflicts(
  b: Body,
  { loans, uses, trait, operation }: ClauseAccess,
) {
  for (const use of uses) {
    const declaration = b.locals.get(use.root)?.span;
    if (!declaration) continue;
    for (const loan of loans) {
      if (loan.declaration !== declaration || !overlaps(use.path, loan.path))
        continue;
      // A recursive function can discover an effect after this clause was
      // checked. Validate only once the complete call graph is available.
      b.world.accessChecks.push(() => {
        if (loan.canRequest(trait, operation))
          fail(
            use.span,
            "Handler conflicts with exclusive access to " + loan.path,
            "access",
          );
      });
    }
  }
}

/** Taking a method as a function value has exactly the visibility of a direct call. */
export function checkVisibility(
  b: Body,
  sig: import("./catalog.js").Signature,
  span: Span,
) {
  const problem = visibilityError(sig, b.scope.module);
  if (problem) fail(span, problem, "access");
}

export function visibilityError(c: Candidate, from: BoundModule) {
  const owner = c.trait?.origin;
  if (owner && owner.module !== from && !owner.decl.pub)
    return "Trait " + owner.decl.name + " is private to " + owner.module.name;
  if (c.receiver && !c.trait && c.module !== from && !c.decl.pub)
    return "Method " + c.decl.name + " is private to " + c.module.name;
}
