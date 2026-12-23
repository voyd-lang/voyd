import { fail } from "../../source.js";
import type { Implementation } from "../catalog.js";
import type { World } from "../check.js";
import type { BoundModule } from "../modules.js";
import { substitute } from "../relations.js";
import {
  hasParam,
  options,
  same,
  type Substitution,
  type Ty,
} from "../types.js";
import { parts } from "./bounds.js";

/** One substitution must unify both the receiver and the trait arguments.
 * Treating them independently misses overlaps such as
 * impl<T> M<T> for Pair<T, i32> and impl<U> M<String> for Pair<String, U>. */
export function checkCoherence(world: World) {
  const groups = new Map<string, Implementation[]>();
  for (const current of world.catalog.impls) {
    if (!current.trait) continue;
    const name = current.trait.origin!.id;
    const previous = groups.get(name) ?? [];
    for (const other of previous) {
      if (current.module.trusted && other.module.trusted) continue;
      const later = current.module.trusted ? other : current;
      if (overlap(world, current, other))
        fail(
          later.decl.target.span,
          "Overlapping implementations of " + name + " for " + later.target.id,
          "trait",
        );
    }
    previous.push(current);
    groups.set(name, previous);
  }
}

function overlap(world: World, a: Implementation, b: Implementation): boolean {
  for (const match of unify(a.trait!, b.trait!, new Map())) {
    for (const slots of unify(a.target, b.target, match)) {
      if (compatibleBounds(world, [a, b], slots)) return true;
    }
  }
  return false;
}

type Constraint = { type: Ty; module: BoundModule };

function compatibleBounds(
  world: World,
  impls: Implementation[],
  slots: Substitution,
): boolean {
  const resolve = (t: Ty): Ty => {
    for (let n = 0; n < slots.size; n++) {
      const next = substitute(world.types, t, slots);
      if (same(t, next)) break;
      t = next;
    }
    return t;
  };
  const constraints = new Map<string, Constraint[]>();
  for (const { env, module } of impls) {
    for (const variable of env.values()) {
      if (!variable.bound) continue;
      const target = resolve(variable),
        bound = resolve(variable.bound);
      if (target.kind === "param") {
        const others = constraints.get(target.id) ?? [];
        const next = { type: bound, module };
        if (others.some((other) => !compatible(world, other, next)))
          return false;
        others.push(next);
        constraints.set(target.id, others);
        continue;
      }
      if (
        !hasParam(target) &&
        !hasParam(bound) &&
        !world.catalog.relations.fits(target, bound, module)
      )
        return false;
    }
  }
  return true;
}

/** There may be future implementations of two unrelated traits. Reject an
 * overlap unless incompatibility follows from the types already in scope. */
function compatible(world: World, a: Constraint, b: Constraint): boolean {
  const x = a.type,
    y = b.type;
  if (same(x, y) || x.kind === "param" || y.kind === "param") return true;
  if (x.kind === "intersection")
    return x.args.every((type) => compatible(world, { ...a, type }, b));
  if (y.kind === "intersection") return compatible(world, b, a);
  if (x.kind === "union")
    return x.variants.some((type) => compatible(world, { ...a, type }, b));
  if (y.kind === "union") return compatible(world, b, a);
  if (x.kind === "record" && y.kind === "record") {
    return x.fields.every((f) => {
      const g = y.fields.find((other) => other.name === f.name);
      return (
        !g ||
        (f.optional === g.optional &&
          compatible(world, { ...a, type: f.type }, { ...b, type: g.type }))
      );
    });
  }
  if (x.kind === "trait" || x.kind === "record") {
    if (y.kind === "trait" || y.kind === "record" || hasParam(x) || hasParam(y))
      return true;
    return world.catalog.relations.fits(y, x, a.module);
  }
  if (y.kind === "trait" || y.kind === "record") return compatible(world, b, a);
  if (x.fn && y.fn) return true;
  return !unify(x, y, new Map()).next().done;
}

/** Each match produces a substitution. A set of alternatives may have
 * several matches; a constraint on a later component can rule out the
 * first one. Never commit a speculative binding to an enclosing search. */
function* unify(a: Ty, b: Ty, slots: Substitution): Generator<Substitution> {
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
