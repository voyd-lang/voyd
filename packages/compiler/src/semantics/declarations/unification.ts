import { substitute } from "../relations.js";
import { CompileError } from "../../source.js";
import {
  distinct,
  hasParam,
  options,
  same,
  type Substitution,
  type Ty,
  type Types,
} from "../types.js";

type Search = {
  slots: Substitution;
  /** Type arguments of an enclosing generic body are fixed, even when
   * they occur next to a variable of the function being inferred. */
  flexible?: (param: Ty) => boolean;
  /** Lookup may discard a branch as soon as an implementation bound fails.
   * Declaration overlap, in contrast, unifies two symbolic implementations. */
  accepts?: (slots: Substitution) => boolean;
  /** Prefer terms constrained by the call over invisible parameters. */
  priority?: (term: Ty) => number;
};

/** A unifier can connect two parameters before it learns either value. */
export function resolveSubstitution(
  types: Types,
  type: Ty,
  slots: Substitution,
) {
  for (let i = 0; i < slots.size; i++) {
    const next = substitute(types, type, slots);
    if (same(type, next)) break;
    type = next;
  }
  return type;
}

export function unify(a: Ty, b: Ty, slots: Substitution) {
  return substitutions(a, b, { slots });
}

/** Each match produces a substitution. A set of alternatives may have
 * several matches; a constraint on a later component can rule out the
 * first one. Never commit a speculative binding to an enclosing search. */
export function* substitutions(
  a: Ty,
  b: Ty,
  search: Search,
): Generator<Substitution> {
  const { slots } = search;
  const resolve = (t: Ty): Ty =>
    t.kind === "param" && slots.has(t.id) ? resolve(slots.get(t.id)!) : t;
  a = resolve(a);
  b = resolve(b);
  if (same(a, b)) {
    yield slots;
    return;
  }
  if (a.kind === "param" || b.kind === "param") {
    const bind = (x: Ty) =>
      x.kind === "param" && (!search.flexible || search.flexible(x));
    if (!bind(a) && !bind(b)) return;
    const [p, t] = bind(a) ? [a, b] : [b, a];
    const contains = (x: Ty): boolean =>
      same(x, p) || parts(x).some((part) => contains(resolve(part)));
    if (!contains(t)) yield new Map(slots).set(p.id, t);
    return;
  }
  if (a.kind === "union" || b.kind === "union") {
    const terms = (t: Ty) =>
      options(t).flatMap((item) => options(resolve(item)));
    yield* unifySet(terms(a), terms(b), search);
    return;
  }
  if (
    a.kind !== b.kind ||
    a.kind === "primitive" ||
    a.origin?.id !== b.origin?.id
  )
    return;
  if (a.kind === "intersection") {
    yield* unifySet(a.args, b.args, search);
    return;
  }
  if (a.kind === "record") {
    if (a.fields.length !== b.fields.length) return;
    const right: Ty[] = [];
    for (const f of a.fields) {
      const g = b.fields.find((other) => other.name === f.name);
      if (!g || f.optional !== g.optional) return;
      right.push(g.type);
    }
    yield* unifyList(parts(a), right, search);
    return;
  }
  if (a.fn && b.fn) {
    const x = a.fn,
      y = b.fn;
    if (
      x.params.some(({ decl }, i) => {
        const other = y.params[i]?.decl;
        return (
          !other ||
          decl.label !== other.label ||
          decl.mutable !== other.mutable ||
          decl.optional !== other.optional
        );
      }) ||
      x.row?.open !== y.row?.open
    )
      return;
    for (const next of unifyList(a.args, b.args, search))
      yield* unifySet(x.row?.types ?? [], y.row?.types ?? [], {
        ...search,
        slots: next,
      });
    return;
  }
  yield* unifyList(a.args, b.args, search);
}

/** Trait arguments are invariant. Bind the known positions before opening
 * an unordered receiver, leaving the other positions for call inference. */
export function knownArguments(pattern: Ty, requirement: Ty, search: Search) {
  const left: Ty[] = [];
  const right: Ty[] = [];
  requirement.args.forEach((type, i) => {
    if (hasParam(type)) return;
    left.push(pattern.args[i]!);
    right.push(type);
  });
  return unifyList(left, right, search);
}

function* unifyList(
  left: Ty[],
  right: Ty[],
  search: Search,
): Generator<Substitution> {
  if (left.length !== right.length) return;
  if (left.length === 0) {
    yield search.slots;
    return;
  }
  if (left.length === 1) {
    yield* substitutions(left[0]!, right[0]!, search);
    return;
  }
  // Positional evidence can pin down a permutation of a preceding union.
  // Solve those equalities before opening an unordered search.
  const ordered = left.map((_, i) => i);
  const unordered = (t: Ty) => t.kind === "union" || t.kind === "intersection";
  const cost = (i: number) =>
    Number(unordered(left[i]!) || unordered(right[i]!));
  ordered.sort((a, b) => cost(a) - cost(b));
  function* match(i: number, current: Substitution): Generator<Substitution> {
    if (i === left.length) {
      yield current;
      return;
    }
    const position = ordered[i]!;
    for (const next of substitutions(left[position]!, right[position]!, {
      ...search,
      slots: current,
    }))
      yield* match(i + 1, next);
  }
  yield* match(0, search.slots);
}

function* unifySet(
  left: Ty[],
  right: Ty[],
  search: Search,
): Generator<Substitution> {
  // Lookup treats even an abstract caller's terms as fixed. Only the
  // overlap checker can bind variables of either declaration.
  if (search.accepts || !right.some(hasParam)) {
    yield* matchConcrete(distinct(left), distinct(right), search);
    return;
  }
  if (!left.some(hasParam)) {
    yield* matchConcrete(distinct(right), distinct(left), search);
    return;
  }
  // Union identity is extensional. Check coverage both ways so equal
  // alternatives can collapse at a concrete specialization.
  const terms = [...left, ...right];
  function* cover(i: number, current: Substitution): Generator<Substitution> {
    if (i === terms.length) {
      yield current;
      return;
    }
    const term = terms[i]!;
    for (const candidate of i < left.length ? right : left) {
      for (const next of substitutions(term, candidate, {
        ...search,
        slots: current,
      })) {
        yield* cover(i + 1, next);
        if (next === current) return;
      }
    }
  }
  yield* cover(0, search.slots);
}

/** Bind each symbolic term once, trying the most constrained terms first.
 * Multiple terms may collapse to the same alternative, as long as every
 * concrete alternative is covered. This avoids enumerating permutations
 * only to discover at the end that a bound had a single possible match. */
function* matchConcrete(
  pattern: Ty[],
  concrete: Ty[],
  search: Search,
): Generator<Substitution> {
  if (pattern.length < concrete.length) return;
  if (!pattern.length) {
    yield search.slots;
    return;
  }
  function* solve(term: Ty, candidate: Ty, slots: Substitution) {
    for (const next of substitutions(term, candidate, { ...search, slots }))
      if (next === slots || !search.accepts || search.accepts(next)) yield next;
  }
  const choices = pattern.map((term) => ({
    term,
    candidates: concrete.filter(
      (candidate) => !solve(term, candidate, search.slots).next().done,
    ),
  }));
  if (choices.some((option) => !option.candidates.length)) return;
  if (!canCover(choices, concrete)) return;
  const priority = search.priority;
  const ranks =
    priority && choices.some((c) => c.candidates.length > 1)
      ? new Map(pattern.map((term) => [term, priority(term)]))
      : undefined;
  choices.sort(
    (a, b) =>
      a.candidates.length - b.candidates.length ||
      (ranks ? ranks.get(b.term)! - ranks.get(a.term)! : 0),
  );
  const needed = new Set(concrete);
  function* cover(i: number, slots: Substitution): Generator<Substitution> {
    if (i === choices.length) {
      if (!needed.size) yield slots;
      return;
    }
    const { term, candidates } = choices[i]!;
    for (const candidate of candidates) {
      if (needed.size === choices.length - i && !needed.has(candidate))
        continue;
      const fresh = needed.delete(candidate);
      for (const next of solve(term, candidate, slots))
        yield* cover(i + 1, next);
      if (fresh) needed.add(candidate);
    }
  }
  yield* cover(0, search.slots);
}

/** Each alternative needs at least one distinct supporting term. A small
 * bipartite matching check rules out groups competing for too few terms
 * before exploring their permutations. Shared variables still need the
 * substitution check in cover. */
function canCover(
  choices: { term: Ty; candidates: Ty[] }[],
  concrete: Ty[],
): boolean {
  const supports = new Map<Ty, Ty[]>();
  for (const { term, candidates } of choices) {
    for (const item of candidates) {
      const terms = supports.get(item) ?? [];
      terms.push(term);
      supports.set(item, terms);
    }
  }
  const taken = new Map<Ty, Ty>();
  function assign(item: Ty, visited: Set<Ty>): boolean {
    for (const term of supports.get(item) ?? []) {
      if (visited.has(term)) continue;
      visited.add(term);
      const prior = taken.get(term);
      if (prior && !assign(prior, visited)) continue;
      taken.set(term, item);
      return true;
    }
    return false;
  }
  return concrete.every((item) => assign(item, new Set()));
}

export function parts(t: Ty): Ty[] {
  if (t.kind === "union") return t.variants;
  if (t.kind === "record") return t.fields.map((f) => f.type);
  if (t.fn?.row) return [...t.args, ...t.fn.row.types];
  return t.args;
}

export function includesParameter(type: Ty, parameter: Ty): boolean {
  return (
    same(type, parameter) ||
    parts(type).some((child) => includesParameter(child, parameter))
  );
}

/** Testing a possible witness can instantiate its own constrained type,
 * e.g. Dep<Book> when trying a blanket bound of Marker & Dep<T>. A failed
 * type obligation rules out this substitution. The declaration and explicit
 * source type arguments are checked independently, outside this probe. */
export function trySpecialization<T>(solve: () => T): T | undefined {
  try {
    return solve();
  } catch (error) {
    if (error instanceof CompileError && error.diagnostic.code === "type")
      return;
    throw error;
  }
}
