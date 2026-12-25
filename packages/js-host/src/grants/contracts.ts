import type { Artifact, Operation } from "@voyd-lang/lib/abi.js";
import { dtoSchema } from "../data.js";
import type { OperationContract } from "./types.js";

/** Descriptors are inert data. Retain no mutable reference supplied by the
 * bindings author, including schemas nested inside a record or union. */
export function snapshot<T extends object>(descriptor: T): T {
  const copy = structuredClone(descriptor);
  const work = new Set<object>([copy]);
  for (const item of work) {
    for (const child of Object.values(item))
      if (child && typeof child === "object") work.add(child);
    Object.freeze(item);
  }
  return copy;
}

export const operationContract = (
  { types }: Pick<Artifact, "types">,
  operation: Operation,
): OperationContract => {
  if (operation.external || operation.mutable)
    throw new TypeError("Expected an immutable contextual operation");
  return {
    id: operation.id,
    effect: operation.effect,
    mode: operation.mode,
    params: operation.params.map((type) => dtoSchema(types, type)),
    result: dtoSchema(types, operation.result),
  };
};

const contracts = new WeakMap<Operation, OperationContract>();

export function checkOperation(
  artifact: Artifact,
  op: Operation,
  expected: OperationContract,
) {
  let actual = contracts.get(op);
  if (!actual) {
    actual = operationContract(artifact, op);
    contracts.set(op, actual);
  }
  if (!sameSchema(actual, expected))
    throw new TypeError(`Operation contract mismatch for ${op.id}`);
}

// Field order is significant. Object property insertion order is not.
export function sameSchema(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameSchema(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}
