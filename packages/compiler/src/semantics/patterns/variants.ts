import { typeText } from "../type-text.js";
import type { Pattern, TypeNode } from "../../parser/ast.js";
import { CompileError, fail, type Span } from "../../source.js";
import type { SymbolRef } from "../modules.js";
import { infer } from "../relations.js";
import {
  byName,
  options,
  same,
  typeParameters,
  type Scope,
  type Ty,
  type Types,
} from "../types.js";

export type Lookup = {
  types: Types;
  scope: Scope;
  /** Retain the visible family if a prior guard removed some alternatives. */
  declared?: Ty;
};

/** An is-test may name a whole subunion. Individual alternatives use the
 * same contextual lookup and generic specialization as match patterns. */
export function resolveTest(context: Lookup, target: TypeNode, input: Ty): Ty {
  const { types, scope } = context;
  if (target.kind === "union") {
    return types.union(
      target.items.map((part) => resolveTest(context, part, input)),
      target.span,
    );
  }
  if (target.kind !== "name" || scope.env.has(target.name))
    return types.resolve(target, scope);
  const ref = byName(scope.module, target.name);
  if (ref && (ref.decl.kind === "alias" || ref.decl.kind === "union")) {
    if (target.args.length || !ref.decl.generics.length)
      return types.resolve(target, scope);
    const params = [...types.variables(ref.decl.generics, ref.module).values()];
    const family = types.instantiate(ref, params, target.span);
    if (family.kind === "union") {
      const slots = new Map<string, Ty>();
      infer(family, input, slots);
      if (params.some((p) => !slots.has(p.id))) {
        fail(
          target.span,
          "Cannot infer a unique specialization of " + target.name,
          "match",
        );
      }
      scope.module.lookup(target.name, target.nameSpan ?? target.span);
      return types.instantiate(
        ref,
        params.map((p) => slots.get(p.id)!),
        target.span,
      );
    }
  }
  return resolveVariant(
    context,
    { ...target, kind: "variant", fields: [] },
    input,
  );
}

/** Resolve an explicitly visible object first. An unrelated short name
 * (including a prelude import) does not hide a member of the matched type. */
export function resolveVariant(
  context: Lookup,
  pattern: Extract<Pattern, { kind: "variant" }>,
  input: Ty,
): Ty {
  const { types, scope } = context;
  const { name, span } = pattern;
  if (scope.env.has(name)) {
    const parameter = types.resolve(
      { kind: "name", name, args: pattern.args, span },
      scope,
    );
    if (
      (parameter.kind !== "object" && parameter.kind !== "param") ||
      !options(input).some((t) => same(t, parameter))
    )
      fail(
        span,
        "Type " + name + " is not an alternative of " + typeText(input),
        "match",
      );
    return parameter;
  }
  const ref = byName(scope.module, name);
  const args = pattern.args.map((arg) => types.resolve(arg, scope));
  const objects = options(input).filter((t) => t.kind === "object");
  const projected = ref?.owner?.decl.kind === "alias";
  const aliased = ref?.decl.kind === "alias" || projected;
  const direct = !ref
    ? []
    : aliased
      ? aliasCandidates({ types, ref, args, span, objects })
      : objects.filter((t) => t.origin?.id === ref.id);
  const matchesArguments = (candidate: Ty) =>
    !args.length ||
    (args.length === candidate.args.length &&
      args.every((arg, i) => same(arg, candidate.args[i]!)));
  const candidates =
    direct.length || projected
      ? aliased
        ? direct
        : direct.filter(matchesArguments)
      : objects.filter(
          (t) =>
            t.name === name &&
            matchesArguments(t) &&
            contextual(context, input, t),
        );
  if (!candidates.length)
    fail(
      span,
      "No visible variant " + name + " matches " + typeText(input),
      "match",
    );
  if (candidates.length > 1) {
    fail(
      span,
      "Ambiguous variant " + name + ". Specify the family or type arguments",
      "match",
    );
  }
  const chosen = candidates[0]!;
  const token = pattern.nameSpan ?? span;
  if (direct.length) {
    scope.module.lookup(name, token);
  } else if (chosen.origin) {
    const family = chosen.origin.owner;
    chosen.origin.module.lookup(
      family ? family.decl.name + "::" + name : name,
      token,
    );
  }
  return chosen;
}

function contextual(
  { scope, declared }: Lookup,
  input: Ty,
  candidate: Ty,
): boolean {
  const origin = candidate.origin;
  if (!origin) return false;
  if (origin.module === scope.module) return true;
  if (!origin.decl.pub) return false;
  const visible = (ref: SymbolRef | undefined) =>
    ref &&
    [...scope.module.symbols.values()].some((group) =>
      group.some((symbol) => symbol.id === ref.id),
    );
  const familyVisible = (family: Ty) =>
    family.kind === "union" &&
    (!!visible(family.origin) || [...(family.aliases ?? [])].some(visible));
  return (
    !!visible(origin.owner) ||
    familyVisible(input) ||
    !!(
      declared &&
      declared.variants.some((t) => same(t, candidate)) &&
      familyVisible(declared)
    )
  );
}

function aliasCandidates({
  types,
  ref,
  args,
  span,
  objects,
}: {
  types: Types;
  ref: SymbolRef;
  args: Ty[];
  span: Span;
  objects: Ty[];
}): Ty[] {
  const { generics, module } = typeParameters(ref);
  if (args.length || !generics.length) {
    const alias = types.instantiate(ref, args, span);
    return objects.filter((candidate) => same(candidate, alias));
  }
  const params = [...types.variables(generics, module).values()];
  const alias = types.instantiate(ref, params, span);
  return matchingAliases({ types, ref, span, objects, params, alias });
}

/** Pattern lookup and constructor hints must test the same substitution,
 * including any fixed parameters and constraints imposed by the alias. */
export function matchingAliases({
  types,
  ref,
  span,
  objects,
  params,
  alias,
}: {
  types: Types;
  ref: SymbolRef;
  span: Span;
  objects: Ty[];
  params: Ty[];
  alias: Ty;
}): Ty[] {
  let rejected: CompileError | undefined;
  const matches = objects.filter((candidate) => {
    const slots = new Map<string, Ty>();
    infer(alias, candidate, slots);
    if (params.some((p) => !slots.has(p.id))) return false;
    // Reinstantiate the alias itself, so its constraints participate in
    // selecting among specializations of the same underlying object.
    try {
      return same(
        candidate,
        types.instantiate(
          ref,
          params.map((p) => slots.get(p.id)!),
          span,
        ),
      );
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      rejected ??= error;
      return false;
    }
  });
  if (!matches.length && rejected) throw rejected;
  return matches;
}
