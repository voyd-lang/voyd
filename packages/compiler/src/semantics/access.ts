import { fail, type Span } from "../source.js";
import type { BoundModule } from "./modules.js";
import type { Candidate } from "./catalog.js";
import type { Body } from "./body.js";
import type { Checked } from "./check.js";
import type { Mask, Requirements } from "./requirements.js";
import type { Ty } from "./types.js";

export type Access = { root: string; path: string; span: Span; capture?: Span };
type CallLoan = {
  declaration: Span;
  path: string;
  canRequest: (trait: string, operation: string) => boolean;
};
export type HandlerAccess = {
  trait: string;
  operation: string;
  fn: Checked;
  loans: Loan[];
};
export type Loan =
  | CallLoan
  | { body: Loan[]; mask: Mask; handlers: HandlerAccess[] };

/** A field loan excludes its ancestors and descendants. A sibling field
 * remains independently accessible, including while an operation waits. */
export const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + ".") || b.startsWith(a + ".");
export const segment = (name: string) =>
  name.replaceAll("%", "%25").replaceAll(".", "%2e");

export const rootName = (path: string) =>
  path.split(".")[0]!.replaceAll("%2e", ".").replaceAll("%25", "%");

/** A dot call may read a single callback field or pass the entire receiver.
 * Keep the resolved reads with the lexical clause, including nested closures.
 * If any specialization needs the whole receiver, check that wider access. */
export class CallReads {
  private readonly fields = new WeakMap<Span, string | null>();

  record(receiver: Span, field?: string) {
    if (this.fields.get(receiver) !== null)
      this.fields.set(receiver, field === undefined ? null : segment(field));
  }

  path(use: Access) {
    const field = this.fields.get(use.span);
    return field == null ? use.path : use.path + "." + field;
  }
}

export type CallEffects = { fn?: Checked; row?: Ty[]; operation?: string };

/** The access covers every callback invoked by an indirect target. Keep
 * their checked bodies as recursive effects can still arrive later. */
export function lend(b: Body, paths: string[], sources: CallEffects[]) {
  for (const path of paths) {
    const root = rootName(path);
    const decl = b.locals.get(root)?.span;
    if (!decl) continue;
    b.writePath(path);
    b.loans.push({
      declaration: decl,
      path,
      canRequest: (trait, id) =>
        sources.some(({ operation, row, fn }) =>
          operation
            ? operation === id
            : row?.some((t) => t.id === trait) ||
              (fn && b.world.rows.requests(fn, trait, id)),
        ),
    });
  }
}

/** Crossing a handler can hide a request, translate it to another operation,
 * or start a new loan in the clause itself. Resolve the live scope tree only
 * after recursive rows and late generic clauses have settled. */
function* outward(loans: Loan[], rows: Requirements): Iterable<CallLoan> {
  for (const scope of loans) {
    if ("canRequest" in scope) {
      yield scope;
      continue;
    }
    const { body, handlers, mask } = scope;
    for (const handler of handlers) yield* outward(handler.loans, rows);
    for (const loan of outward(body, rows)) {
      const reached = handlers.filter(({ trait, operation }) =>
        loan.canRequest(trait, operation),
      );
      yield {
        ...loan,
        canRequest(trait, id) {
          const excluded = mask.get(trait);
          const visible = excluded !== "all" && !excluded?.has(id);
          return (
            (visible && loan.canRequest(trait, id)) ||
            reached.some(({ fn }) => rows.requests(fn, trait, id))
          );
        },
      };
    }
  }
}

type ClauseAccess = {
  loans: Loan[];
  uses: Access[];
  calls: CallReads;
  trait: string;
  operation: string;
};
export function checkConflicts(
  b: Body,
  { loans, uses, calls, trait, operation }: ClauseAccess,
) {
  const captures = uses.flatMap((use) => {
    const binding = b.locals.get(use.root);
    return binding?.value.place ? [{ use, declaration: binding.span }] : [];
  });
  if (!captures.length) return;
  b.world.accessChecks.push(() => {
    for (const loan of outward(loans, b.world.rows)) {
      for (const { use, declaration } of captures) {
        if (
          loan.declaration === declaration &&
          overlaps(calls.path(use), loan.path) &&
          loan.canRequest(trait, operation)
        )
          fail(
            use.span,
            "Handler conflicts with exclusive access to " + loan.path,
            "access",
          );
      }
    }
  });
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
