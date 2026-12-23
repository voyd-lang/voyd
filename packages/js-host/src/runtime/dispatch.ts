import type { Place, Site } from "../contract.js";
import { copy, record, typeOf } from "../values.js";
import type { Invocation } from "./machine.js";

/** A concrete witness is needed even for apparently self-describing values.
 * A union and one of its alternatives may implement the same trait separately.
 * Every scalar also retains its source type across the externref boundary. */
type TraitObject = {
  witness: string;
  value: unknown;
};

export function trait(_ctx: Invocation, site: Site, [value]: unknown[]) {
  if (isTraitObject(value)) return copy(value);
  return box({
    witness: site.types?.[0] ?? site.inputs[0],
    value: copy(value),
  });
}

function box(data: TraitObject): TraitObject {
  return record("$trait", data);
}

export function dispatch(ctx: Invocation, site: Site, args: unknown[]) {
  const mutable = site.name === "mutable";
  const place = args[0] as Place<TraitObject>;
  const receiver = mutable ? place.get() : args[0];
  if (!isTraitObject(receiver)) {
    throw new TypeError(`Missing trait witness for ${typeOf(receiver)}`);
  }
  const concrete = receiver.witness;
  const targets = site.targets;
  if (!targets || !Object.hasOwn(targets, concrete)) {
    return ctx.panic(site.span, `No trait implementation for ${concrete}`);
  }
  args[0] = mutable ? payload(place, concrete) : receiver.value;
  return ctx.invoke({ target: targets[concrete], captures: [] }, args);
}

function isTraitObject(value: unknown): value is TraitObject {
  return typeOf(value) === "$trait";
}

/** A method can replace its entire concrete receiver. A caller lending a
 * trait-typed variable can additionally replace the witness itself. */
function payload(place: Place<TraitObject>, witness: string): Place {
  return {
    get: () => place.get().value,
    set: (value) => place.set(box({ witness, value })),
  };
}
