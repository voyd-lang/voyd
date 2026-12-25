import {
  resolveSubstitution,
  substitutions,
  trySpecialization,
} from "./declarations/unification.js";
import { literalDefault } from "./numbers.js";
import type { Expr } from "../parser/ast.js";
import { CompileError } from "../source.js";
import { grouped, type Input } from "./arguments.js";
import type { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import { infer, inferShape, substitute } from "./relations.js";
import { byName, hasParam, same, type Parameter, type Ty } from "./types.js";
import { optionalPayload } from "./values.js";

type Slots = Map<string, Ty>;
type Context = {
  sig: Signature;
  args: Input[];
  binding: number[][];
  hints: Slots;
  contextual?: boolean;
};
type Evidence = { parameter: Parameter; node: Expr; known?: Ty };

/** Context may flow from a later argument into an earlier callback or empty
 * literal. These isolated checks contribute only hints. The selected call
 * checks and stages every real argument, in source order, in its own body. */
export function inferHints(
  b: Body,
  { sig, args, binding, hints, contextual }: Context,
) {
  if (!sig.env.size || b.world.inferringArguments) return;
  const inputs: Evidence[] = [];
  for (const [i, a] of args.entries()) {
    const positions = binding[i]!;
    const p = sig.params[positions[0]!]!;
    if (!grouped(a, p)) {
      inputs.push({ parameter: p, node: a.value, known: a.checked?.type });
      continue;
    }
    if (a.value.kind === "record") {
      for (const field of a.value.fields) {
        if (!field.name) continue;
        const param = positions
          .map((pos) => sig.params[pos]!)
          .find((x) => x.decl.label === field.name);
        if (param) inputs.push({ parameter: param, node: field.value });
      }
    }
  }
  const first = inputs.findIndex(
    ({ parameter, node, known }) =>
      !known &&
      b.unresolved(substitute(b.types, parameter.type, hints)) &&
      needsHint(b, node),
  );
  if (first < 0 || first === inputs.length - 1) return;
  let pending = inputs
    .slice(first + 1)
    .filter((e) => hasParam(e.parameter.type));
  while (pending.length) {
    const prior = hints.size;
    pending = pending.filter(({ parameter, node, known }) => {
      const target = substitute(b.types, parameter.type, hints);
      if (!b.unresolved(target)) return false;
      try {
        const type = known ?? probeType(b, node, target);
        if (type.id !== "never" && !b.unresolved(type))
          inferArgument(parameter, type, { body: b, slots: hints, contextual });
        return false;
      } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return true;
      }
    });
    if (prior === hints.size) break;
  }
}

function needsHint(b: Body, e: Expr) {
  if (e.kind === "name") return !b.locals.has(e.name);
  if (e.kind === "number") return !!literalDefault(e);
  return !["string", "bool", "void"].includes(e.kind);
}

function probeType(b: Body, node: Expr, target: Ty) {
  const isolated = b.world.probe(b);
  isolated.world.inferringArguments = true;
  return isolated.expr(node, target.kind === "param" ? undefined : target).type;
}

export function inferArgument(
  p: Parameter,
  source: Ty,
  {
    body,
    slots,
    contextual,
  }: { body: Body; slots: Slots; contextual?: boolean },
) {
  if (p.decl.optional && source.id === "None") return;
  const payload = p.decl.optional
    ? (optionalPayload(source) ??
      (source.origin?.id === "Some" ? source.args[0] : undefined))
    : undefined;
  const match = contextual ? infer : inferShape;
  const actual = payload ?? source;
  match(p.type, actual, slots);
  // A conversion to a trait parameter can supply the element type for a
  // later callback even when the argument has a different nominal type.
  // Only a unique witness can contribute evidence.
  if (p.type.kind === "trait" && !body.unresolved(actual)) {
    const target = substitute(body.types, p.type, slots);
    if (body.unresolved(target)) {
      const witness = inferWitness(body, actual, target);
      if (witness) match(target, witness, slots);
    }
  }
}

/** A grouped literal is checked field-by-field against the same label types
 * as individually supplied arguments. Extra fields are still allowed. */
export function argumentHint(
  b: Body,
  arg: Input,
  {
    params,
    positions,
    resolve,
  }: { params: Parameter[]; positions: number[]; resolve: (t: Ty) => Ty },
) {
  const p = params[positions[0]!]!;
  if (grouped(arg, p)) {
    if (arg.value.kind !== "record" || arg.value.type) return;
    const labels = new Set(arg.value.fields.map((field) => field.name));
    return b.types.record(
      positions
        .filter((pos) => labels.has(params[pos]!.decl.label))
        .map((pos) => {
          const { decl, type } = params[pos]!;
          return { name: decl.label!, type: resolve(type), optional: false };
        }),
    );
  }
  const target = resolve(p.type);
  if (p.decl.optional) {
    const name =
      arg.value.kind === "record"
        ? arg.value.type
        : arg.value.kind === "call"
          ? arg.value.callee
          : undefined;
    if (
      name?.kind === "name" &&
      byName(b.scope.module, name.name)?.id === "Some"
    )
      return b.types.optional(target);
  }
  return target.kind === "param" && b.unresolved(target) ? undefined : target;
}

/** A constrained argument can determine additional variables. A witness may
 * be explicit on a concrete receiver or promised by a trait dependency. */
export function inferConstraints(b: Body, sig: Signature, slots: Slots) {
  let previous = -1;
  while (previous !== slots.size) {
    previous = slots.size;
    for (const variable of sig.env.values()) {
      const actual = slots.get(variable.id);
      if (!actual || !variable.bound) continue;
      const bound = substitute(b.types, variable.bound, slots);
      for (const requirement of bound.kind === "intersection"
        ? bound.args
        : [bound]) {
        if (!b.unresolved(requirement)) continue;
        if (requirement.kind === "record") {
          infer(requirement, actual.bound ?? actual, slots);
          continue;
        }
        if (requirement.kind !== "trait") continue;
        const witness = inferWitness(b, actual, requirement);
        if (witness) infer(requirement, witness, slots);
      }
    }
  }
}

/** A known key in Convert<Key, V> can eliminate witnesses or bind a
 * parameter of an open impl such as Convert<T, T>. Only unique, fully
 * determined witnesses can supply evidence for another argument. */
function inferWitness(b: Body, actual: Ty, requirement: Ty) {
  let chosen: Ty | undefined;
  for (const { trait, open } of b.catalog.witnesses(actual, requirement)) {
    for (const trial of substitutions(trait, requirement, {
      slots: new Map(),
      flexible: (t) => b.unresolved(t),
    })) {
      const candidate = trySpecialization(() =>
        resolveSubstitution(b.types, requirement, trial),
      );
      if (!candidate || b.unresolved(candidate)) continue;
      if (open && !b.catalog.match(open, actual, candidate)) continue;
      if (chosen && !same(chosen, candidate)) return;
      chosen = candidate;
    }
  }
  return chosen;
}
