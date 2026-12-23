import { typeText } from "./type-text.js";
import type { Reference } from "../api.js";
import type { Pattern } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { IR } from "./codegen-view/index.js";
import { runtime, type Value } from "./ir.js";
import { resolveVariant, type Lookup } from "./patterns/variants.js";
import { fieldVisible, memberType, type Ty } from "./types.js";

type Context = Lookup & { references?: Reference[] };
type Binding = { name: string; span: Span; value: Value };
type Plan = { condition: IR; bindings: Binding[]; narrowed?: Ty };
type Projection = { name: string; type: Ty; span: Span };
type Path = Projection[];
type Test = {
  path: Path;
  column: string;
  span: Span;
  alternatives: Ty[];
  chosen: Ty;
};
type Analysis = {
  tests: Test[];
  bindings: { name: string; span: Span; type: Ty; path: Path }[];
  narrowed?: Ty;
};

/** The caller stores the scrutinee once. Only the winning branch evaluates
 * its bindings. Parent tag checks guard all nested field projections. */
export function planPattern(
  input: Context & { pattern: Pattern; value: Value },
): Plan {
  const { pattern, value } = input;
  return lower(analyze(input, pattern, value.type), pattern.span, value);
}

/** Check written arms before reporting a missing alternative. This keeps
 * their bindings and narrowed members available while a match is unfinished. */
export function mapMatchArms<T>(
  input: Context & { patterns: Pattern[]; span: Span; value: Value },
  visit: (plan: Plan, index: number) => T,
): T[] {
  const type = input.value.type;
  const coverage = { ...input, type };
  const plans = analyzePatterns(coverage);
  const arms = plans.map((plan, i) => {
    if (!plan.narrowed && type.kind === "union" && i) {
      // A nested pattern can leave part of a variant for the fallback.
      // Reuse the same coverage proof with that top-level tag fixed.
      const previous = plans.slice(0, i);
      const remaining = type.variants.filter((variant) => {
        const rows = previous.flatMap(({ tests }) => {
          const head = tests[0];
          if (!head || head.path.length) return [tests];
          return head.chosen.id === variant.id ? [tests.slice(1)] : [];
        });
        return missing(rows) !== undefined;
      });
      if (remaining.length && remaining.length < type.variants.length) {
        plan.narrowed = input.types.union(remaining, input.span);
        for (const binding of plan.bindings)
          if (!binding.path.length) binding.type = plan.narrowed;
      }
    }
    return visit(lower(plan, input.patterns[i]!.span, input.value), i);
  });
  checkCoverage(coverage, plans);
  return arms;
}

function lower(plan: Analysis, span: Span, value: Value): Plan {
  const project = (path: Path) =>
    path.reduce(
      (parent, { name, type, span }) =>
        runtime(span, "field", type.id, [parent], { name }),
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
          span,
        }),
      )
    : ({ kind: "literal", type: "bool", value: true, span } as const);
  const bindings = plan.bindings.map(({ name, span, path, type }) => ({
    name,
    span,
    value: {
      type,
      ir: project(path),
      input: path.reduce<Value["input"]>(
        (source, part) => source?.fields?.get(part.name),
        value.input,
      ),
    },
  }));
  return { condition, bindings, narrowed: plan.narrowed };
}

type CoverageRequest = Context & { type: Ty; patterns: Pattern[]; span: Span };

function analyzePatterns(input: CoverageRequest) {
  return input.patterns.map((p) => analyze(input, p, input.type));
}

export function checkCoverage(
  input: CoverageRequest,
  plans = analyzePatterns(input),
): void {
  const gap = missing(plans.map((p) => p.tests));
  if (gap) {
    const example = gap
      .map(
        ({ path, chosen }) =>
          (path.length ? path.map((p) => p.name).join(".") + " is " : "") +
          typeText(chosen),
      )
      .join(" and ");
    fail(
      input.span,
      "Non-exhaustive match. Missing " + (example || typeText(input.type)),
      "match",
    );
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
  const defaults: Test[][] = [];
  const groups = new Map<string, Test[][]>();
  for (const row of rows) {
    const test = row.find((t) => t.column === pivot.column);
    if (!test) {
      defaults.push(row);
      continue;
    }
    const group = groups.get(test.chosen.id) ?? [];
    group.push(row.filter((t) => t !== test));
    groups.set(test.chosen.id, group);
  }
  // For an unmentioned constructor only the defaults apply. If they are
  // exhaustive, they also cover every constructor that was mentioned.
  const absent = pivot.alternatives.find((t) => !groups.has(t.id));
  if (absent) {
    const gap = missing(defaults);
    return gap && [{ ...pivot, chosen: absent }, ...gap];
  }
  for (const chosen of pivot.alternatives) {
    const gap = missing([...groups.get(chosen.id)!, ...defaults]);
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
    if (pattern.kind === "bind")
      return bind({ name: pattern.name, span, type, path });
    const shape = type.kind === "param" && type.bound ? type.bound : type;
    if (pattern.kind === "tuple") {
      if (
        shape.kind !== "tuple" ||
        pattern.items.length !== shape.args.length
      ) {
        fail(span, "Tuple pattern does not match " + typeText(type), "match");
      }
      pattern.items.forEach((item, index) => {
        const part = shape.args[index]!;
        visit(item, part, [
          ...path,
          { name: String(index), type: part, span: item.span },
        ]);
      });
      return;
    }
    const target =
      pattern.kind === "variant"
        ? resolveVariant(context, pattern, shape)
        : shape;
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
        bind({ name, type: target, path, span: pattern.asSpan ?? span });
      }
    } else if (!["record", "object", "intersection"].includes(shape.kind)) {
      fail(
        span,
        "Expected a record or object for this pattern, got " + typeText(type),
        "match",
      );
    }
    const fields = new Set<string>();
    for (const field of pattern.fields) {
      if (fields.has(field.name))
        fail(field.span, "Duplicate pattern field " + field.name, "match");
      fields.add(field.name);
      const member = target.fields.find((f) => f.name === field.name);
      if (!member)
        fail(
          field.span,
          "Unknown field " + field.name + " on " + typeText(target),
          "match",
        );
      if (!fieldVisible(member, scope.module)) {
        fail(
          field.span,
          "Private field " + field.name + " is not visible here",
          "access",
        );
      }
      if (member.decl) {
        context.references?.push({
          span: field.nameSpan ?? field.span,
          definition: member.decl.nameSpan ?? member.decl.span,
        });
      }
      const part = memberType(member, types);
      visit(field.value, part, [
        ...path,
        { name: field.name, type: part, span: field.span },
      ]);
    }
  }
  visit(root, type, []);
  return plan;
}
