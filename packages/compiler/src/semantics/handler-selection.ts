import type { Expression, FnDecl, Handler } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import { infer, substitute } from "./relations.js";
import type { Mask, OperationKey } from "./requirements.js";
import { operationInfo } from "./targets.js";
import { same, type Ty } from "./types.js";

export type Selection = {
  sig: Signature;
  handler?: Handler;
  /** An unannotated method parameter handles every requested specialization. */
  family: boolean;
  fixed?: Map<string, Ty>;
};

type Coverage = {
  trait: Ty;
  ids: Set<OperationKey>;
  declarations: Map<FnDecl, Selection[]>;
};

/** A closed handler must include each declared instance method. An explicit
 * clause for a generic method can select one specialization by its arguments.
 * Other specializations are either forwarded by try open or diagnosed. */
export function selectHandlers(b: Body, e: Expression<"try" | "with">) {
  const mask: Mask = new Map();
  if (e.kind === "with") {
    const trait = b.types.resolve(e.trait, b.scope);
    if (trait.kind !== "trait")
      fail(e.trait.span, "with requires a trait capability", "effect");
    mask.set(trait.id, "all");
    return { mask, trait, selections: operations(b, trait) };
  }
  const covered = new Map<string, Coverage>();
  const selections = e.handlers.map((h) => {
    const selection = selectOperation(b, h);
    const { sig, family } = selection;
    const trait = sig.trait!;
    const group = covered.get(trait.id) ?? {
      trait,
      ids: new Set<OperationKey>(),
      declarations: new Map<FnDecl, Selection[]>(),
    };
    const previous = group.declarations.get(sig.decl) ?? [];
    if (previous.some((other) => overlaps(other, selection)))
      fail(h.span, "Duplicate handler for " + sig.decl.name, "effect");
    if (!family) group.ids.add(operationInfo(b.world, sig).id);
    else if (!selection.fixed?.size) group.ids.add(sig.decl.span.start);
    previous.push(selection);
    group.declarations.set(sig.decl, previous);
    covered.set(trait.id, group);
    return selection;
  });
  for (const { trait, ids, declarations } of covered.values()) {
    const methods = operations(b, trait);
    if (!e.open) {
      const missing = methods.find(({ sig }) => !declarations.has(sig.decl));
      if (missing)
        fail(
          e.span,
          "Incomplete handler, missing operation " + missing.sig.decl.name,
          "effect",
        );
      mask.set(trait.id, "all");
      continue;
    }
    const remaining = methods
      .map(({ sig, family }) =>
        family ? sig.decl.span.start : operationInfo(b.world, sig).id,
      )
      .filter((key) => !ids.has(key));
    mask.set(trait.id, remaining.length ? { ids, remaining } : "all");
  }
  return { mask, selections, trait: undefined };
}

function overlaps(left: Selection, right: Selection) {
  for (const [name, value] of left.fixed ?? []) {
    const other = right.fixed?.get(name);
    if (other && !same(value, other)) return false;
  }
  return true;
}

function operations(b: Body, trait: Ty): Selection[] {
  return b.catalog
    .requirements(trait)
    .filter((c) => c.decl.params[0]?.name === "self")
    .map((c) => {
      const family = c.decl.generics.length > 0;
      const env = family
        ? b.types.variables(c.decl.generics, c.module, c.env)
        : c.env;
      return { sig: b.catalog.signature({ ...c, env }), family };
    });
}

function selectOperation(b: Body, h: Handler): Selection {
  const trait = b.types.resolve(h.trait, b.scope);
  const options = operations(b, trait).filter(
    ({ sig }) => sig.decl.name === h.name,
  );
  if (options.length > 1 && h.params.some((p) => !p.type))
    fail(
      h.span,
      "Overloaded handler arguments need explicit type annotations",
      "effect",
    );
  const supplied = h.params.map(
    (p) => p.type && b.types.resolve(p.type, b.scope),
  );
  const applicable = options.flatMap(({ sig }) => specialize(b, sig, supplied));
  const exact = applicable.filter(({ sig }) => !sig.decl.generics.length);
  const matches = exact.length ? exact : applicable;
  if (matches.length !== 1)
    fail(
      h.span,
      "Expected a unique operation signature for " + h.name,
      "effect",
    );
  const match = matches[0]!;
  const { sig } = match;
  if (h.nameSpan)
    b.world.analysis.references.push({
      span: h.nameSpan,
      definition: sig.decl.nameSpan ?? sig.decl.span,
    });
  if ((h.mode === "resume") !== sig.decl.resume)
    fail(
      h.span,
      "Handler continuation must be " + (sig.decl.resume ? "resume" : "tail"),
      "effect",
    );
  for (const [i, param] of h.params.entries()) {
    const operation = sig.params[i + 1]!.decl;
    if (
      param.mutable !== operation.mutable ||
      (param.optional && !operation.optional)
    )
      fail(
        param.span,
        "Handler parameters must match the operation's write permissions and optionality",
        "access",
      );
  }
  return { ...match, handler: h };
}

function specialize(
  b: Body,
  template: Signature,
  supplied: (Ty | undefined)[],
): Selection[] {
  if (template.params.length !== supplied.length + 1) return [];
  const slots = new Map<string, Ty>();
  supplied.forEach((type, i) => {
    if (type) infer(template.params[i + 1]!.type, type, slots);
  });
  const env = new Map(template.env);
  const fixed = new Map<string, Ty>();
  for (const { name } of template.decl.generics) {
    const variable = template.env.get(name)!;
    const type = slots.get(variable.id);
    if (!type) continue;
    if (
      variable.bound &&
      !b.relations.fits(
        type,
        substitute(b.types, variable.bound, slots),
        b.scope.module,
      )
    )
      return [];
    env.set(name, type);
    fixed.set(name, type);
  }
  const sig = slots.size ? b.catalog.signature({ ...template, env }) : template;
  if (supplied.some((type, i) => type && !same(type, sig.params[i + 1]!.type)))
    return [];
  return [{ sig, family: fixed.size < sig.decl.generics.length, fixed }];
}
