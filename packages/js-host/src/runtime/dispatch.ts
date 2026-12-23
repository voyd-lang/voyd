import type { Place, Site } from "../contract.js";
import { copy, record, typeOf } from "../values.js";
import { isTraitObject, payload, type TraitObject } from "../values/core.js";
import type { Invocation } from "./machine.js";

/** A concrete witness is needed even for apparently self-describing values.
 * A union and one of its alternatives may implement the same trait separately.
 * Every scalar also retains its source type across the externref boundary. */
export function trait(
  _ctx: Invocation,
  site: Site,
  [value]: unknown[],
): TraitObject {
  return record("$trait", {
    witness: site.types?.[0] ?? site.inputs[0],
    value: copy(value),
    ...(site.targets && { projections: site.targets }),
  });
}

export function dispatch(ctx: Invocation, site: Site, args: unknown[]) {
  const mutable = site.name === "mutable";
  let place = args[0] as Place;
  const value = mutable ? place.get() : args[0];
  if (!isTraitObject(value)) {
    throw new TypeError(`Missing trait witness for ${typeOf(value)}`);
  }
  let receiver = value;
  const targets = site.targets;
  // A trait can implement another trait directly. Its methods see the
  // boxed receiver. Requirements inherited from that receiver keep using
  // the inner witness, including during a mutable receiver loan.
  for (;;) {
    const concrete = receiver.witness;
    if (mutable) place = payload(place as Place<TraitObject>);
    if (targets && Object.hasOwn(targets, concrete)) {
      args[0] = mutable ? place : receiver.value;
      return ctx.invoke({ target: targets[concrete], captures: [] }, args);
    }
    if (!isTraitObject(receiver.value))
      return ctx.panic(site.span, `No trait implementation for ${concrete}`);
    receiver = receiver.value;
  }
}
