import { fail } from "../../source.js";
import type { Catalog, Implementation } from "../catalog.js";
import { substitute } from "../relations.js";
import { hasParam, same, type Substitution, type Ty } from "../types.js";
import {
  includesParameter,
  knownArguments,
  trySpecialization,
  substitutions,
} from "./unification.js";

type Context = Pick<Catalog, "types" | "relations">;
export type InputFilter = {
  priority: (term: Ty) => number;
  accepts: (slots: Substitution) => boolean;
  record: (slots: Substitution) => void;
};
export type Selection = {
  selected?: Ty;
  filter?: (trait: Ty) => InputFilter | undefined;
};
type Search = Selection & {
  impl: Implementation;
  receiver: Ty;
  requirement?: Ty;
  allowOpen?: boolean;
};

/** Match an implementation with a receiver, optionally fixing the trait
 * or only its known arguments. Unordered alternatives can bind generic
 * parameters in more than one way. Distinct witnesses remain candidates
 * until the call is resolved. Two substitutions for one witness conflict. */
export function* specializations(
  context: Context,
  { impl, receiver, selected, requirement, filter, allowOpen = false }: Search,
): Generator<Implementation & { open?: boolean }> {
  const { target, trait } = impl;
  if (selected && (!trait || trait.origin?.id !== selected.origin?.id)) return;
  if (!impl.env.size) {
    if (same(target, receiver) && (!selected || same(trait!, selected)))
      yield impl;
    return;
  }
  // Union identity belongs to its alternatives. An alias can retain a
  // different origin for docs and layout without affecting dispatch.
  if (
    target.kind !== "param" &&
    target.kind !== "union" &&
    target.origin?.id !== receiver.origin?.id
  )
    return;
  const initial = new Map<string, Ty>();
  const witnesses = new Map<string, Implementation>();
  let inputs: InputFilter | undefined;
  const accepts = (slots: Substitution) =>
    !!trySpecialization(() => partialBounds(context, impl, slots)) &&
    (!inputs || inputs.accepts(slots));
  const search = { slots: initial, accepts };
  const matches = selected
    ? substitutions(trait!, selected, search)
    : requirement && trait
      ? knownArguments(trait, requirement, search)
      : [initial];
  for (const partial of matches) {
    const candidates = () =>
      substitutions(target, receiver, {
        slots: partial,
        accepts,
        priority: inputs?.priority,
      });
    let remaining = candidates();
    for (;;) {
      const next = remaining.next();
      if (next.done) break;
      const slots = next.value;
      const concrete = trySpecialization(() =>
        specialize(context, { impl, receiver, selected, slots, allowOpen }),
      );
      if (!concrete) continue;
      const key = concrete.trait?.id ?? "";
      const previous = witnesses.get(key);
      if (previous) {
        for (const [name, type] of previous.env)
          if (!same(concrete.env.get(name)!, type)) ambiguous(impl);
        continue;
      }
      witnesses.set(key, concrete);
      inputs?.record(slots);
      yield concrete;
      // Keep the first two alternatives in normal diagnostic order.
      // Only a genuinely ambiguous receiver needs a search ordered by
      // call evidence. Reuse the same witness map to discard repeats.
      if (filter && trait && !concrete.open && witnesses.size === 2) {
        inputs = filter(trait);
        if (!inputs) continue;
        inputs.record(slots);
        remaining = candidates();
      }
    }
  }
}

export function ambiguous(impl: Implementation): never {
  fail(
    impl.decl.target.span,
    "Ambiguous implementation parameters for " +
      (impl.trait?.name ?? impl.target.name) +
      ". Multiple substitutions match the same receiver",
    "trait",
  );
}

function partialBounds(
  { types, relations }: Context,
  impl: Implementation,
  slots: Map<string, Ty>,
): boolean {
  for (const param of impl.env.values()) {
    const actual = slots.get(param.id);
    if (!actual || !param.bound || hasParam(actual)) continue;
    if (
      hasParam(param.bound) &&
      [...impl.env.values()].some(
        (p) => !slots.has(p.id) && includesParameter(param.bound!, p),
      )
    )
      continue;
    const required = substitute(types, param.bound, slots);
    if (!hasParam(required) && !relations.fits(actual, required, impl.module))
      return false;
  }
  return true;
}

function specialize(
  { types, relations }: Context,
  {
    impl,
    receiver,
    selected,
    slots,
    allowOpen,
  }: {
    impl: Implementation;
    receiver: Ty;
    selected?: Ty;
    slots: Map<string, Ty>;
    allowOpen: boolean;
  },
): (Implementation & { open?: boolean }) | undefined {
  const env = new Map<string, Ty>();
  let bindings = 0;
  const pending: Ty[] = [];
  for (const [name, param] of impl.env) {
    const actual = slots.get(param.id);
    if (actual) bindings++;
    else if (
      !includesParameter(receiver, param) &&
      !(selected && includesParameter(selected, param))
    ) {
      if (
        !allowOpen ||
        !impl.trait ||
        includesParameter(impl.target, param) ||
        !includesParameter(impl.trait, param)
      )
        return;
      pending.push(param);
    }
    env.set(name, actual ?? param);
  }
  // Coherence unifies in both directions; lookup can only bind the
  // implementation's variables, never those of the caller.
  if (bindings !== slots.size) return;
  for (const [name, param] of impl.env) {
    if (
      param.bound &&
      !pending.some(
        (p) => same(p, param) || includesParameter(param.bound!, p),
      ) &&
      !relations.fits(
        env.get(name)!,
        substitute(types, param.bound, slots),
        impl.module,
      )
    )
      return;
  }
  if (!same(substitute(types, impl.target, slots), receiver)) return;
  const trait = impl.trait && substitute(types, impl.trait, slots);
  if (selected && !same(trait!, selected)) return;
  return { ...impl, env, target: receiver, trait, open: !!pending.length };
}
