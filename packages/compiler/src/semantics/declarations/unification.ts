import { CompileError } from "../../source.js";
import {
  hasParam,
  options,
  same,
  type Substitution,
  type Ty,
} from "../types.js";

/** Each match produces a substitution. A set of alternatives may have
 * several matches; a constraint on a later component can rule out the
 * first one. Never commit a speculative binding to an enclosing search. */
export function* unify(
  a: Ty,
  b: Ty,
  slots: Substitution,
): Generator<Substitution> {
  const resolve = (t: Ty): Ty =>
    t.kind === "param" && slots.has(t.id) ? resolve(slots.get(t.id)!) : t;
  a = resolve(a);
  b = resolve(b);
  if (same(a, b)) {
    yield slots;
    return;
  }
  if (a.kind === "param" || b.kind === "param") {
    const [p, t] = a.kind === "param" ? [a, b] : [b, a];
    const contains = (x: Ty): boolean =>
      same(x, p) || parts(x).some((part) => contains(resolve(part)));
    if (!contains(t)) yield new Map(slots).set(p.id, t);
    return;
  }
  if (a.kind === "union" || b.kind === "union") {
    yield* unifySet(options(a), options(b), slots);
    return;
  }
  if (
    a.kind !== b.kind ||
    a.kind === "primitive" ||
    a.origin?.id !== b.origin?.id
  )
    return;
  if (a.kind === "intersection") {
    yield* unifySet(a.args, b.args, slots);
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
    yield* unifyList(parts(a), right, slots);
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
    for (const next of unifyList(a.args, b.args, slots))
      yield* unifySet(x.row?.types ?? [], y.row?.types ?? [], next);
    return;
  }
  yield* unifyList(a.args, b.args, slots);
}

function* unifyList(
  left: Ty[],
  right: Ty[],
  slots: Substitution,
): Generator<Substitution> {
  if (left.length !== right.length) return;
  function* match(i: number, current: Substitution): Generator<Substitution> {
    if (i === left.length) {
      yield current;
      return;
    }
    for (const next of unify(left[i]!, right[i]!, current))
      yield* match(i + 1, next);
  }
  yield* match(0, slots);
}

function* unifySet(
  left: Ty[],
  right: Ty[],
  slots: Substitution,
): Generator<Substitution> {
  // Cover the concrete side first. Each distinct concrete alternative
  // immediately rules out reusing a variable bound to a different type.
  if (left.some(hasParam) && !right.some(hasParam))
    [left, right] = [right, left];
  if (
    left.length > right.length &&
    !left.some(hasParam) &&
    !right.some((t) => t.kind === "param")
  )
    return;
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
      for (const next of unify(term, candidate, current)) {
        yield* cover(i + 1, next);
        if (next === current) return;
      }
    }
  }
  yield* cover(0, slots);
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
