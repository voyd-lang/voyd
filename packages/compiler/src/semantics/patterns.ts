import type { Pattern } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { IR } from "./codegen-view/index.js";
import { runtime, type Value } from "./ir.js";
import type { SymbolRef } from "./modules.js";
import { infer, substitute } from "./relations.js";
import {
  byName,
  fieldVisible,
  memberType,
  options,
  same,
  type Scope,
  type Ty,
  type Types,
} from "./types.js";

type Context = { types: Types; scope: Scope };
type Binding = { name: string; span: Span; value: Value };
type Plan = { condition: IR; bindings: Binding[]; narrowed?: Ty };
type Projection = { name: string; type: Ty; span: Span };
type Path = Projection[];
type Test = { path: Path; column: string; span: Span; alternatives: Ty[]; chosen: Ty };
type Analysis = {
  tests: Test[];
  bindings: { name: string; span: Span; type: Ty; path: Path }[];
  narrowed?: Ty;
};

/** The caller stores the scrutinee once. Only the winning branch evaluates
 * its bindings. Parent tag checks guard all nested field projections. */
export function planPattern(input: Context & { pattern: Pattern; value: Value }): Plan {
  const { pattern, value } = input;
  const plan = analyze(input, pattern, value.type);
  const project = (path: Path) =>
    path.reduce(
      (parent, { name, type, span }) => runtime(span, "field", type.id, [parent], { name }),
      value.ir,
    );
  const tests = plan.tests.map(({ path, span, chosen, alternatives }) =>
    runtime(span, "is", "bool", [project(path)], {
      name: chosen.id,
      types: alternatives.map((t) => t.id),
    }),
  );
  const condition = tests.length
    ? tests.reduce(
        (left, right): IR => ({
          kind: "binary",
          type: "bool",
          op: "and",
          left,
          right,
          span: pattern.span,
        }),
      )
    : ({ kind: "literal", type: "bool", value: true, span: pattern.span } as const);
  const bindings = plan.bindings.map(({ name, span, path, type }) => ({
    name,
    span,
    value: { type, ir: project(path) },
  }));
  return { condition, bindings, narrowed: plan.narrowed };
}

export function checkCoverage(
  input: Context & { type: Ty; patterns: Pattern[]; span: Span },
): void {
  const rows = input.patterns.map((p) => analyze(input, p, input.type).tests);
  const gap = missing(rows);
  if (gap) {
    const example = gap
      .map(
        ({ path, chosen }) =>
          (path.length ? path.map((p) => p.name).join(".") + " is " : "") + chosen.id,
      )
      .join(" and ");
    fail(input.span, "Non-exhaustive match. Missing " + (example || input.type.id), "match");
  }
}

/**
 * A row is a conjunction of discriminant tests. Split on one constructor
 * column, passing wildcard rows through every alternative. Children come
 * after their parent, so recursive types only expand as far as the source
 * pattern. An empty row covers the whole remaining subspace.
 */
function missing(rows: Test[][]): Test[] | undefined {
  if (!rows.length) return [];
  if (rows.some((row) => row.length === 0)) return;
  const pivot = rows[0]![0]!;
  for (const chosen of pivot.alternatives) {
    const specialized = rows.flatMap((row) => {
      const test = row.find((t) => t.column === pivot.column);
      if (!test) return [row];
      return same(test.chosen, chosen) ? [row.filter((t) => t !== test)] : [];
    });
    const gap = missing(specialized);
    if (gap) return [{ ...pivot, chosen }, ...gap];
  }
}

function analyze(context: Context, root: Pattern, type: Ty): Analysis {
  const { types, scope } = context;
  const plan: Analysis = { tests: [], bindings: [] };
  const names = new Set<string>();
  const bind = (binding: Analysis["bindings"][number]) => {
    if (binding.name === "_") return;
    if (names.has(binding.name))
      fail(binding.span, "Duplicate pattern binding " + binding.name, "match");
    names.add(binding.name);
    plan.bindings.push(binding);
  };

  function visit(pattern: Pattern, type: Ty, path: Path) {
    const { span } = pattern;
    if (pattern.kind === "else") return;
    if (pattern.kind === "bind") return bind({ name: pattern.name, span, type, path });
    const shape = type.kind === "param" && type.bound ? type.bound : type;
    if (pattern.kind === "tuple") {
      if (shape.kind !== "tuple" || pattern.items.length !== shape.args.length) {
        fail(span, "Tuple pattern does not match " + type.id, "match");
      }
      pattern.items.forEach((item, index) => {
        const part = shape.args[index]!;
        visit(item, part, [...path, { name: String(index), type: part, span: item.span }]);
      });
      return;
    }
    const target = pattern.kind === "variant" ? resolveVariant(context, pattern, shape) : shape;
    if (pattern.kind === "variant") {
      if (!path.length) plan.narrowed = target;
      if (shape.kind === "union") {
        plan.tests.push({
          path,
          span,
          column: JSON.stringify(path.map((p) => p.name)),
          alternatives: shape.variants,
          chosen: target,
        });
      }
      if (pattern.as) {
        const name = pattern.as;
        bind({ name, type: target, path, span: { ...span, start: span.end - name.length } });
      }
    } else if (!["record", "object", "intersection"].includes(shape.kind)) {
      fail(span, "Expected a record or object for this pattern, got " + type.id, "match");
    }
    const fields = new Set<string>();
    for (const field of pattern.fields) {
      if (fields.has(field.name))
        fail(field.span, "Duplicate pattern field " + field.name, "match");
      fields.add(field.name);
      const member = target.fields.find((f) => f.name === field.name);
      if (!member) fail(field.span, "Unknown field " + field.name + " on " + target.id, "match");
      if (!fieldVisible(member, scope.module)) {
        fail(field.span, "Private field " + field.name + " is not visible here", "access");
      }
      const part = memberType(member, types);
      visit(field.value, part, [...path, { name: field.name, type: part, span: field.span }]);
    }
  }
  visit(root, type, []);
  return plan;
}

/** Resolve an explicitly visible object first. An unrelated short name
 * (including a prelude import) does not hide a member of the matched type. */
function resolveVariant(
  context: Context,
  pattern: Extract<Pattern, { kind: "variant" }>,
  input: Ty,
): Ty {
  const { types, scope } = context;
  const { name, span } = pattern;
  const ref = byName(scope.module, name);
  const args = pattern.args.map((arg) => types.resolve(arg, scope));
  const objects = options(input).filter((t) => t.kind === "object");
  const direct = ref && objects.filter((t) => t.origin?.id === ref.id);
  const matchesArguments = (candidate: Ty) =>
    !args.length || (args.length === candidate.args.length &&
      args.every((arg, i) => same(arg, candidate.args[i]!)));
  const candidates = ref?.decl.kind === "alias"
    ? objects.filter(matchesAlias({ types, ref, args, span }))
    : direct?.length
      ? direct.filter(matchesArguments)
      : objects.filter(t => t.name === name && matchesArguments(t) && contextual(scope, input, t));
  if (!candidates.length)
    fail(span, "No visible variant " + name + " matches " + input.id, "match");
  if (candidates.length > 1) {
    fail(span, "Ambiguous variant " + name + ". Specify the family or type arguments", "match");
  }
  const chosen = candidates[0]!;
  const token = { ...span, end: span.start + name.length };
  if (direct?.length || ref?.decl.kind === "alias") {
    scope.module.lookup(name, token);
  } else if (chosen.origin) {
    const family = chosen.origin.owner;
    chosen.origin.module.lookup(family ? family.decl.name + "::" + name : name, token);
  }
  return chosen;
}

function contextual(scope: Scope, input: Ty, candidate: Ty): boolean {
  const origin = candidate.origin;
  if (!origin) return false;
  if (origin.module === scope.module) return true;
  if (!origin.decl.pub) return false;
  const visible = (ref: SymbolRef | undefined) => ref &&
    [...scope.module.symbols.values()].some(group => group.some(symbol => symbol.id === ref.id));
  return !!visible(origin.owner) || (input.kind === "union" && !!visible(input.origin));
}

function matchesAlias({ types, ref, args, span }: {
  types: Types; ref: SymbolRef; args: Ty[]; span: Span;
}): (candidate: Ty) => boolean {
  if (ref.decl.kind !== "alias" || args.length || !ref.decl.generics.length) {
    const alias = types.instantiate(ref, args, span);
    return candidate => same(candidate, alias);
  }
  const params = types.variables(ref.decl.generics, ref.module);
  const alias = types.instantiate(ref, [...params.values()], span);
  return candidate => {
    const slots = new Map<string, Ty>();
    infer(alias, candidate, slots);
    return same(candidate, substitute(types, alias, slots));
  };
}
