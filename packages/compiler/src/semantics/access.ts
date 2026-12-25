import { fail, type Span } from "../source.js";
import type { BoundModule } from "./modules.js";
import type { Candidate, Catalog } from "./catalog.js";
import type { Body } from "./body.js";
import type { Checked } from "./check.js";
import type { Mask, Requirements } from "./requirements.js";
import type { Ty } from "./types.js";

export type Access = { root: string; path: string; span: Span; capture?: Span };
type Request = (trait: string, operation: string) => boolean;
type CallLoan = {
  declaration: Span;
  path: string;
  canRequest: Request;
};
export type HandlerAccess = {
  trait: string;
  operation: string;
  fn: Checked;
  loans: Loan[];
  beforeResume?: Request;
};
interface Scope<T> {
  body: T[];
  mask: Mask;
  handlers: HandlerAccess[];
}
export type Loan = CallLoan | Scope<Loan>;
export type RequestSite =
  | { span: Span; canRequest: Request }
  | Scope<RequestSite>;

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

/** Requests made by a clause after resume returns cannot see an outstanding
 * loan from the resumed computation. Keep all sites, even when the same
 * operation also occurs before resumption. Nested prompts mask or translate
 * sites within their own bodies. The clause's public row stays unchanged. */
export function requestsFrom(
  sites: RequestSite[],
  pending: (span: Span) => boolean,
  rows: Requirements,
): Request {
  const sources = sites.flatMap((site) => {
    if ("canRequest" in site)
      return pending(site.span) ? [site.canRequest] : [];
    const inner = requestsFrom(site.body, pending, rows);
    // A nested handler's own resume only completes its inner body. Its
    // enclosing clause can still hold the original loan afterwards.
    return [
      translate(site, inner, (handler, trait, id) =>
        rows.requests(handler.fn, trait, id),
      ),
    ];
  });
  return (trait, id) => sources.some((request) => request(trait, id));
}

function translate(
  { mask, handlers }: Pick<Scope<unknown>, "mask" | "handlers">,
  request: Request,
  through: (handler: HandlerAccess, trait: string, id: string) => boolean,
): Request {
  // This is first queried after inference. Reuse the reached clauses so
  // nested scopes do not recursively rescan each inner handler per query.
  let reached: HandlerAccess[] | undefined;
  return (trait, id) => {
    const excluded = mask.get(trait);
    const visible = excluded !== "all" && !excluded?.ids.has(id);
    if (visible && request(trait, id)) return true;
    reached ??= handlers.filter((h) => request(h.trait, h.operation));
    return reached.some((handler) => through(handler, trait, id));
  };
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
    const { body, handlers } = scope;
    for (const handler of handlers) yield* outward(handler.loans, rows);
    for (const loan of outward(body, rows)) {
      yield {
        ...loan,
        canRequest: translate(
          scope,
          loan.canRequest,
          (handler, trait, id) =>
            handler.beforeResume?.(trait, id) ??
            rows.requests(handler.fn, trait, id),
        ),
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
  const problem = visibilityError(sig, b.scope.module, b.catalog);
  if (problem) fail(span, problem, "access");
}

export function visibilityError(
  c: Candidate,
  from: BoundModule,
  catalog: Catalog,
) {
  const owner = c.trait?.origin;
  const pub = catalog.implVisibility(c.decl) ?? owner?.decl.pub;
  if (pub) return;
  if (owner && owner.module !== from)
    return "Trait " + owner.decl.name + " is private to " + owner.module.name;
  if (c.receiver && !c.trait && c.module !== from)
    return "Method " + c.decl.name + " is private to " + c.module.name;
}
