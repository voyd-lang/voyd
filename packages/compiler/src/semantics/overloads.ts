import { typeText } from "./type-text.js";
import { literalDefault } from "./numbers.js";
import type { FnDecl } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import {
  bindArgs,
  grouped,
  parameterContract,
  type Input,
} from "./arguments.js";
import type { Body } from "./body.js";
import type { Candidate, Signature } from "./catalog.js";
import {
  argumentHint,
  inferHints,
  inferArgument,
  inferConstraints,
} from "./inference.js";
import { runtime, type Value } from "./ir.js";
import { infer, substitute } from "./relations.js";
import {
  argumentShape,
  hasParam,
  memberType,
  shapeHasParam,
  type Ty,
} from "./types.js";

export type Request = {
  name: string;
  args: Input[];
  span: Span;
  expected?: Ty;
  typeArgs?: Ty[];
  decl?: FnDecl;
  nameSpan?: Span;
};
export type Match = {
  sig: Signature;
  values: Value[];
  binding: number[][];
  score: number;
  slots: Map<string, Ty>;
};

export function resolveCall(
  b: Body,
  req: Request,
  groups: Candidate[][],
): Match {
  const { span, name, args } = req;
  const labels = new Set<string>();
  for (const arg of args) {
    if (!arg.label) continue;
    if (labels.has(arg.label))
      fail(
        arg.labelSpan ?? arg.span,
        "Duplicate argument label " + arg.label,
        "overload",
      );
    labels.add(arg.label);
  }
  let error: CompileError | undefined;
  const viable = groups
    .map((group) =>
      group.flatMap((c) => {
        const { generics } = c.decl;
        if (req.typeArgs?.length && req.typeArgs.length !== generics.length)
          return [];
        const env = b.types.variables(generics, c.module, c.env);
        const sig = b.catalog.signature({ ...c, env });
        if (sig.operation) sig.params = sig.params.slice(1);
        else sig.params = parameterContract(b, sig)?.params ?? sig.params;
        const binding = bindArgs(sig.params, args);
        return binding ? [{ sig, binding }] : [];
      }),
    )
    .filter((group) => group.length);
  for (const [index, group] of viable.entries()) {
    const unique = group.length === 1 && index === viable.length - 1;
    if (unique) {
      const { sig, binding } = group[0]!;
      return match(b, req, { sig, binding, contextual: true });
    }
    const applicable: Match[] = [];
    for (const candidate of group) {
      try {
        const isolated = b.world.probe(b);
        isolated.selecting = true;
        applicable.push(match(isolated, req, candidate));
      } catch (err) {
        if (!(err instanceof CompileError)) throw err;
        error ??= err;
      }
    }
    if (!applicable.length) continue;
    applicable.sort((a, c) => c.score - a.score);
    if (applicable[0]!.score === applicable[1]?.score)
      fail(span, "Ambiguous overload for " + name, "overload");
    const selected = applicable[0]!;
    return match(b, req, { ...selected, contextual: true });
  }
  if (error) throw error;
  if (!groups.some((g) => g.length))
    fail(span, "Unknown function or method " + name, "resolve");
  const available = new Set(
    groups
      .flat()
      .flatMap((c) => c.decl.params.flatMap((p) => (p.label ? [p.label] : []))),
  );
  const unknown = args.find((a) => a.label && !available.has(a.label));
  if (unknown) {
    const expected = available.size
      ? " Available labels are " + [...available].join(", ") + "."
      : " This call takes positional arguments.";
    fail(
      unknown.labelSpan ?? unknown.span,
      "Unknown argument label " +
        unknown.label +
        " for " +
        name +
        "." +
        expected,
      "overload",
    );
  }
  fail(
    span,
    "No overload of " +
      name +
      " accepts these argument labels, arity or type arguments",
    "overload",
  );
}

type CandidateMatch = {
  sig: Signature;
  binding: number[][];
  contextual?: boolean;
};
function match(
  b: Body,
  req: Request,
  { sig, binding, contextual }: CandidateMatch,
): Match {
  const slots = new Map<string, Ty>();
  for (const [i, t] of (req.typeArgs ?? []).entries()) {
    const variable = sig.env.get(sig.decl.generics[i]!.name)!;
    slots.set(variable.id, t);
  }
  // A result context can supply a hint to a nested generic call only
  // after argument labels and types have left a single target.
  const context = new Map(slots);
  if (contextual && sig.result && req.expected)
    infer(sig.result, req.expected, context);
  inferHints(b, { sig, args: req.args, binding, hints: context, contextual });
  let score = 0;
  const values = req.args.map((a, index) => {
    const p = sig.params[binding[index]![0]!]!;
    const t = substitute(b.types, p.type, slots);
    const hint = argumentHint(b, a, {
      params: sig.params,
      positions: binding[index]!,
      resolve: (type) =>
        substitute(b.types, substitute(b.types, type, slots), context),
    });
    // An empty literal can match an array parameter whose element type will
    // be fixed after selection. It cannot select a lower-priority UFCS call.
    const deferred =
      !contextual &&
      a.value.kind === "array" &&
      a.value.items.length === 0 &&
      hint?.origin?.id === "Array" &&
      b.unresolved(hint);
    const evaluated =
      a.checked ??
      (deferred
        ? { type: hint, ir: runtime(a.span, "array", hint.id) }
        : b.expr(a.value, hint));
    const v = a.mutable ? b.storage(evaluated) : evaluated;
    if (literalDefault(a.value) === t.id) score += 1;
    if (
      grouped(a, p) &&
      !["record", "object", "intersection"].includes(v.type.kind)
    )
      fail(
        a.span,
        "A group of labeled arguments requires a record or object",
        "overload",
      );
    for (const pos of binding[index]!) {
      const param = sig.params[pos]!;
      const field =
        grouped(a, param) &&
        v.type.fields.find((f) => f.name === param.decl.label);
      if (grouped(a, param) && !field) {
        if (param.decl.default || param.decl.optional) continue;
        fail(a.span, "Missing argument label " + param.decl.label, "overload");
      }
      const source = field ? memberType(field, b.types) : v.type;
      const pattern = param.type;
      inferArgument(param, source, { body: b, slots, contextual });
      const want = substitute(b.types, pattern, slots);
      const ok =
        (!!source.fn && !!want.fn && sameFunctionShape(b, source, want)) ||
        b.relations.fits(source, want, b.scope.module) ||
        (param.decl.optional &&
          b.relations.fits(source, b.types.optional(want), b.scope.module));
      if (!ok && !b.unresolved(want)) {
        if (param.decl.mutable)
          fail(
            a.span,
            "Writable storage must match exactly. Expected " +
              typeText(want) +
              " but found " +
              typeText(source),
            "access",
          );
        if (want.fn && source.fn && want.fn.row && !want.fn.row.open)
          fail(
            a.span,
            "Callback type or effect row exceeds the bound of " + req.name,
            "effect",
          );
        b.relations.check(source, want, b.scope.module, a.span);
      }
      // A type parameter belonging to the caller is fixed here. In a
      // generic body, Array<T> still matches Array<T> more closely than
      // a conversion to Sequence<T>.
      if (!shapeHasParam(pattern) || !b.unresolved(pattern))
        score += argumentShape(source) === argumentShape(want) ? 6 : 3;
      else if (pattern.kind !== "param")
        score += argumentShape(source) === argumentShape(want) ? 2 : 1;
      if (
        a.value.kind === "lambda" &&
        want.fn &&
        a.value.params.length === want.fn.params.length
      )
        score += 1;
    }
    return v;
  });
  inferConstraints(b, sig, slots);
  for (const variable of sig.env.values()) {
    const actual = slots.get(variable.id);
    if (!actual || !variable.bound) continue;
    const constraint = substitute(b.types, variable.bound, slots);
    if (!b.unresolved(constraint)) {
      if (!b.relations.fits(actual, constraint, b.scope.module))
        fail(
          req.span,
          "Type " +
            typeText(actual) +
            " does not satisfy " +
            typeText(constraint),
          "trait",
        );
      score += 1;
    }
  }
  if (!contextual && sig.partialImpl) {
    const trait = substitute(b.types, sig.trait!, slots);
    if (!b.unresolved(trait))
      checkImplementation(b, { ...sig, trait }, req.span);
  }
  // Compare receiver patterns, independent of the number of variables.
  // Pair<A, B> is more specific than T even though it has two parameters.
  const pattern = sig.receiverPattern;
  if (pattern && hasParam(pattern))
    score -= pattern.kind === "param" ? (pattern.bound ? 2 : 3) : 1;
  return { sig, values, binding, score, slots };
}

/** Trait-only parameters may be inferred from operation arguments or a
 * result hint. Recheck constraints that depended on their final values. */
export function checkImplementation(b: Body, sig: Signature, span: Span) {
  if (!sig.partialImpl) return;
  const trait = sig.trait!;
  if (b.unresolved(trait))
    fail(
      span,
      "Cannot infer the trait arguments of " + typeText(trait),
      "trait",
    );
  if (!b.catalog.match(sig.partialImpl, sig.receiver!, trait))
    fail(span, "Receiver does not implement " + typeText(trait), "trait");
}

function sameFunctionShape(b: Body, source: Ty, target: Ty): boolean {
  const a = source.fn!,
    t = target.fn!;
  return (
    a.params.length === t.params.length &&
    a.params.every(
      (p, i) =>
        argumentShape(p.type) === argumentShape(t.params[i]!.type) &&
        p.decl.label === t.params[i]!.decl.label &&
        p.decl.optional === t.params[i]!.decl.optional,
    ) &&
    (a.result.fn && t.result.fn
      ? sameFunctionShape(b, a.result, t.result)
      : b.relations.fits(a.result, t.result, b.scope.module))
  );
}
