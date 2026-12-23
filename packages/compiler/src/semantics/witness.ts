import type { Catalog } from "./catalog.js";
import { same, type Member, type Ty } from "./types.js";

/** A concrete generic parameter keeps its own representation. Only an
 * existential value needs a witness for the erased receiver. */
export function hasWitness(type: Ty): boolean {
  return (
    type.kind === "trait" ||
    (type.kind === "intersection" && type.args.some(hasWitness))
  );
}

/** Widening an existential to one of its declared requirements preserves
 * its witness. An implementation on the existential itself needs a new
 * outer dispatch layer whose receiver is the original boxed value. */
export function forwardsWitness(
  catalog: Catalog,
  source: Ty,
  target: Ty,
): boolean {
  if (!hasWitness(source)) return false;
  const available = catalog.dependencies(source);
  return catalog
    .dependencies(target)
    .every((needed) => available.some((trait) => same(trait, needed)));
}

/** A structural view of a concrete value may be copied independently. On a
 * trait object the methods still operate on the hidden original, so a write
 * through its fields must be valid for every possible implementation. */
export function writableProjection(owner: Ty, field: Member): boolean {
  return !hasWitness(owner) || exact(field.type) || declares(owner, field.name);
}

function exact(type: Ty): boolean {
  return (
    type.kind === "primitive" ||
    type.kind === "object" ||
    (type.kind === "tuple" && type.args.every(exact))
  );
}

function declares(owner: Ty, name: string): boolean {
  if (owner.kind === "intersection")
    return owner.args.some((part) => declares(part, name));
  return (
    owner.kind === "object" && owner.fields.some((field) => field.name === name)
  );
}
