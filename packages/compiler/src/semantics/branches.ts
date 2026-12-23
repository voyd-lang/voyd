import { typeText } from "./type-text.js";
import { numericHint } from "./numbers.js";
import type { State } from "./flow.js";
import { mergedInput } from "./callback-inputs.js";
import { retainRows } from "./callbacks.js";
import type { Expr, Expression } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Body } from "./body.js";
import type { IR } from "./codegen-view/index.js";
import { block, runtime, select, unit, type Value } from "./ir.js";
import { mapMatchArms } from "./patterns.js";
import { resolveTest } from "./patterns/variants.js";
import { options, same, type Ty } from "./types.js";

type Arm = { condition?: IR; value: Value };
type Context = { b: Body; expected?: Ty; discard: boolean };
type Facts = Map<string, Ty>;
type Guard = { ir: IR; yes: Facts; no: Facts };

/** Check every arm in its own lexical scope. Delaying the coercions until
 * all arms are known lets an unannotated choice infer a union. */
export function branches(
  b: Body,
  e: Expression<"if" | "match">,
  expected?: Ty,
  discard = false,
): Value {
  const choices = e.kind === "match" ? e.cases : e.branches;
  const numeric =
    !discard && (!expected || b.unresolved(expected))
      ? numericHint(
          b,
          choices.map((arm) => arm.body),
        )
      : undefined;
  const context = {
    b,
    expected: discard ? undefined : (numeric ?? expected),
    discard,
  };
  const prefix: IR[] = [];
  const arms =
    e.kind === "match"
      ? matchArms(context, e, prefix)
      : b.scoped(e.span, () => ifArms(context, e));
  const terminal =
    !arms.at(-1)?.condition &&
    arms.every((arm) => arm.value.type.id === "never");
  const hint = terminal
    ? b.types.get("never")
    : discard
      ? b.types.get("void")
      : (expected ??
        b.relations.join(
          arms.map((arm) => arm.value.type),
          b.scope.module,
          e.span,
        ));
  const type = retainRows(
    b.types,
    hint,
    arms.map((arm) => arm.value.type),
  );
  const result = arms.reduceRight((rest, { condition, value }) => {
    const ir = discard ? value.ir : b.coerce(value, type, value.ir.span).ir;
    return condition ? select(e.span, type.id, condition, ir, rest) : ir;
  }, unit(e.span));
  return {
    type,
    ir: block([...prefix, result], e.span, type.id),
    input: mergedInput(arms.map((arm) => arm.value)),
  };
}

export function isTest(b: Body, e: Expression<"is">): Value {
  return { type: b.types.get("bool"), ir: typeGuard(b, e).ir };
}

/** Short-circuit expressions are control flow: checking the right operand
 * sees only the alternatives which can reach it. */
export function guard(b: Body, e: Expr): Guard {
  if (e.kind === "is") return typeGuard(b, e);
  if (e.kind === "unary" && e.op === "not") {
    const { ir, yes, no } = guard(b, e.value);
    return {
      ir: { kind: "unary", type: "bool", span: e.span, op: "not", value: ir },
      yes: no,
      no: yes,
    };
  }
  if (e.kind === "binary" && (e.op === "and" || e.op === "or")) {
    const left = guard(b, e.left);
    const and = e.op === "and";
    const reach = and ? left.yes : left.no;
    const before = b.flow.snapshot();
    const right = b.scoped(e.right.span, () => {
      refine(b, reach);
      return guard(b, e.right);
    });
    // The RHS may have replaced storage narrowed by the left operand.
    const valid = [...reach].filter(([name]) => {
      const span = b.locals.get(name)!.span;
      return (before.get(span) ?? 0) === b.revision(span);
    });
    const yes = new Map([...valid, ...right.yes]);
    const no = new Map([...valid, ...right.no]);
    return {
      ir: {
        kind: "binary",
        type: "bool",
        op: e.op,
        left: left.ir,
        right: right.ir,
        span: e.span,
      },
      yes: and ? yes : common(b, left.yes, yes),
      no: and ? common(b, left.no, no) : no,
    };
  }
  return { ir: b.condition(e), yes: new Map(), no: new Map() };
}

function ifArms({ b, expected, discard }: Context, e: Expression<"if">): Arm[] {
  const last = e.branches.length - 1;
  const entry = b.flow.snapshot(),
    paths: State[] = [];
  // Type-check all arms. Only reachable successors change storage at the join.
  let remaining = true;
  const arms = e.branches.map(({ condition, body, span }, index) => {
    if (!condition && index !== last)
      fail(span, "The else clause must be last");
    const test = condition && guard(b, condition);
    const next = b.flow.snapshot();
    const value = b.scoped(body.span, () => {
      if (test) refine(b, test.yes);
      return b.expr(body, expected, discard);
    });
    const fixed = condition?.kind === "bool" ? condition.value : undefined;
    if (remaining && fixed !== false && value.type.id !== "never")
      paths.push(b.flow.snapshot());
    if (fixed) remaining = false;
    b.flow.restore(next);
    if (test) refine(b, test.no);
    return { condition: test?.ir, value };
  });
  if (e.branches[last]?.condition) {
    if (!discard) fail(e.span, "A value-producing if needs an else");
    if (remaining) paths.push(b.flow.snapshot());
  }
  b.flow.join(entry, paths);
  return arms;
}

function matchArms(
  { b, expected, discard }: Context,
  e: Expression<"match">,
  prefix: IR[],
): Arm[] {
  const source = b.expr(e.value);
  const value = {
    type: source.type,
    ir: b.store(source.ir, prefix),
    input: source.input,
  };
  const entry = b.flow.snapshot(),
    paths: State[] = [];
  const arms = mapMatchArms(
    {
      types: b.types,
      scope: b.scope,
      declared: declaredType(b, e.value),
      references: b.world.analysis.references,
      value,
      span: e.span,
      patterns: e.cases.map((c) => c.pattern),
    },
    (plan, index) => {
      const { span, body } = e.cases[index]!;
      return b.scoped(span, () => {
        b.flow.restore(entry);
        if (plan.narrowed && e.value.kind === "name") {
          refine(b, new Map([[e.value.name, plan.narrowed]]));
        }
        const bindings = plan.bindings.flatMap(({ name, span, value }) =>
          b.bindPattern({ kind: "bind", name, span }, value, false),
        );
        const result = b.expr(body, expected, discard);
        if (result.type.id !== "never") paths.push(b.flow.snapshot());
        return {
          // Exhaustiveness proves the final pattern if no earlier guard succeeded.
          condition: index === e.cases.length - 1 ? undefined : plan.condition,
          value: {
            type: result.type,
            input: result.input,
            resultSpan: result.resultSpan ?? body.span,
            ir: block([...bindings, result.ir], span),
          },
        };
      });
    },
  );
  b.flow.join(entry, paths);
  return arms;
}

function typeGuard(b: Body, e: Expression<"is">): Guard {
  const { types, scope } = b;
  const value = b.expr(e.value);
  const input =
    value.type.kind === "param" && value.type.bound
      ? value.type.bound
      : value.type;
  const target = e.type;
  const chosen = resolveTest(
    { types, scope, declared: declaredType(b, e.value) },
    target,
    input,
  );
  const all = options(input);
  const selected = options(chosen);
  if (
    selected.some(
      (t) =>
        (t.kind !== "object" && t.kind !== "param") ||
        !all.some((a) => same(a, t)),
    )
  ) {
    fail(
      target.span,
      "Type " +
        typeText(chosen) +
        " is not an alternative of " +
        typeText(input),
      "match",
    );
  }
  const prefix: IR[] = [];
  const stable = selected.length === 1 ? value.ir : b.store(value.ir, prefix);
  const tests = selected.map((t) =>
    runtime(e.span, "is", "bool", [stable], {
      name: t.id,
      types: all.map((a) => a.id),
    }),
  );
  const test = tests.reduce(
    (left, right): IR => ({
      kind: "binary",
      type: "bool",
      op: "or",
      span: e.span,
      left,
      right,
    }),
  );
  const yes: Facts = new Map();
  const no: Facts = new Map();
  if (e.value.kind === "name" && b.locals.has(e.value.name)) {
    yes.set(e.value.name, chosen);
    const rest = all.filter((a) => !selected.some((t) => same(a, t)));
    if (rest.length) no.set(e.value.name, types.union(rest, e.span));
  }
  return {
    ir: prefix.length ? block([...prefix, test], e.span) : test,
    yes,
    no,
  };
}

function declaredType(b: Body, e: Expr) {
  return e.kind === "name" ? b.locals.get(e.name)?.declared : undefined;
}

/** A narrower read does not turn a union slot into a writable variant. */
export function refine(b: Body, facts: Facts) {
  for (const [name, type] of facts) {
    const binding = b.local(name);
    if (!binding || same(binding.value.type, type)) continue;
    b.locals.set(name, {
      ...binding,
      declared: binding.declared ?? binding.value.type,
      revision: b.revision(binding.span),
      value: { ...binding.value, type },
    });
  }
}

function common(b: Body, first: Facts, second: Facts): Facts {
  const facts: Facts = new Map();
  for (const [name, t] of first) {
    const other = second.get(name);
    if (other) facts.set(name, b.types.union([t, other], b.extent));
  }
  return facts;
}
