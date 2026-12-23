import type { Expr } from "../parser/ast.js";
import { CompileError } from "../source.js";
import { bindArgs, grouped, type Input } from "./arguments.js";
import type { Body } from "./body.js";
import type { InputFilter } from "./declarations/implementations.js";
import { includesParameter, parts } from "./declarations/unification.js";
import { literalDefault, numberValue } from "./numbers.js";
import { substitute } from "./relations.js";
import {
  byName,
  hasParam,
  typeParameters,
  type FunctionType,
  type Parameter,
  type Substitution,
  type Ty,
} from "./types.js";

type Call = {
  name: string;
  instance: boolean;
  args?: Input[];
  hint?: FunctionType;
};
type Evidence = { source: Ty; pattern: Ty };

/** Prune permutations of an unordered receiver only when a known argument
 * cannot convert to a settled parameter. Full overload resolution still
 * owns contextual typing, access, effect rows and candidate ranking. */
export function methodSearch(
  b: Body,
  trait: Ty,
  call: Call,
): InputFilter | undefined {
  return tentative(() => filter(b, trait, call));
}

// If a tentative signature or conversion has an unfulfilled obligation,
// leave it to ordinary overload resolution and its diagnostics.
function tentative<T>(check: () => T) {
  try {
    return check();
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
  }
}

function filter(b: Body, trait: Ty, call: Call) {
  const { name, instance } = call;
  const inputs: Ty[] = [];
  const alternatives: Evidence[][] = [];
  for (const req of b.catalog.requirements(trait)) {
    if (
      req.decl.name !== name ||
      (req.decl.params[0]?.name === "self") !== instance
    )
      continue;
    const env = b.types.variables(req.decl.generics, req.module, req.env);
    const params = b.types
      .params(req.decl.params, { ...req, env }, trait)
      .slice(instance ? 1 : 0);
    const tests = argumentEvidence(b, call, params);
    if (!tests) continue;
    alternatives.push(tests);
    inputs.push(...params.map((p) => p.type));
    for (const variable of req.decl.generics) {
      const bound = env.get(variable.name)?.bound;
      if (bound) inputs.push(bound);
    }
  }

  const relevant = parameters(trait).filter((v) =>
    inputs.some((t) => includesParameter(t, v)),
  );
  const known = alternatives.flat().map((test) => test.pattern);
  function priority(term: Ty): number {
    if (term.kind !== "param") return Math.max(0, ...parts(term).map(priority));
    if (known.some((pattern) => includesParameter(pattern, term))) return 2;
    return Number(relevant.includes(term));
  }

  // Two distinct traits with identical callable inputs already tie. A
  // third cannot distinguish them. Results are deliberately absent here.
  const counts = new Map<string, number>();
  function key(slots: Substitution) {
    const values: string[] = [];
    for (const variable of relevant) {
      const t = slots.get(variable.id);
      if (!t || hasParam(t)) return;
      values.push(t.id);
    }
    return JSON.stringify(values);
  }
  return {
    priority,
    accepts(slots: Substitution) {
      const fits = ({ source, pattern }: Evidence) => {
        const target = substitute(b.types, pattern, slots);
        return (
          hasParam(target) ||
          !!target.fn ||
          b.relations.fits(source, target, b.scope.module)
        );
      };
      if (
        tentative(() => alternatives.some((tests) => tests.every(fits))) ===
        false
      )
        return false;
      const id = key(slots);
      return !id || (counts.get(id) ?? 0) < 2;
    },
    record(slots: Substitution) {
      const id = key(slots);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    },
  };
}

function argumentEvidence(b: Body, { args, hint }: Call, params: Parameter[]) {
  if (!args) {
    // An unannotated method value cannot distinguish two candidates. With
    // a function hint, only input shapes take part in choosing a method.
    if (!hint || params.length !== hint.params.length) return;
    return params.flatMap((p, i) => evidence(b, p.type, hint.params[i]!.type));
  }
  const binding = bindArgs(params, args);
  if (!binding) return;
  return args.flatMap((input, index) => {
    const param = params[binding[index]![0]!]!;
    if (grouped(input, param) || param.decl.optional || input.mutable)
      return [];
    return evidence(b, param.type, input.checked?.type ?? input.value);
  });
}

function parameters(t: Ty): Ty[] {
  if (t.kind === "param") return [t];
  return [...new Set(parts(t).flatMap(parameters))];
}

function evidence(b: Body, pattern: Ty, value: Ty | Expr): Evidence[] {
  if (!hasParam(pattern)) return [];
  const source = "id" in value ? value : rigidType(b, value);
  if (pattern.kind === "tuple") {
    const items =
      source?.kind === "tuple"
        ? source.args
        : value.kind === "tuple" && "items" in value
          ? value.items
          : undefined;
    if (items?.length === pattern.args.length)
      return items.flatMap((item, i) => evidence(b, pattern.args[i]!, item));
  }
  return source && !source.fn && !hasParam(source) ? [{ pattern, source }] : [];
}

/** Expressions that need context, can change storage or invoke user code
 * supply no early evidence. Never evaluate an argument to prune a search. */
function rigidType(b: Body, value: Expr) {
  if (value.kind === "name") {
    const local = b.local(value.name)?.value;
    return !local?.place && !local?.refinement ? local?.type : undefined;
  }
  if (value.kind === "record" && value.type?.kind === "name") {
    const ref = byName(b.scope.module, value.type.name);
    if (ref && !typeParameters(ref).generics.length && !value.type.args.length)
      return b.types.instantiate(ref, [], value.span);
  }
  if (value.kind === "string") return b.types.get("String");
  if (value.kind === "bool" || value.kind === "void")
    return b.types.get(value.kind);
  if (value.kind === "number" && !literalDefault(value))
    return numberValue(b.types, value).type;
}
