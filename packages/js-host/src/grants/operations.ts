import type { EffectHandler } from "../runtime/options.js";
import { snapshot } from "./contracts.js";
export type { CapabilityImplementation } from "./types.js";
import type {
  CapabilityBinding,
  CapabilityGrant,
  OperationBinding,
  OperationBindings,
  OperationContract,
  OperationGrant,
  OperationHandler,
  ValueHandler,
} from "./types.js";

/** Typed bindings return ordinary values. Only continuation handlers can
 * explicitly end a computation or retain a one-shot continuation. */
export function defineOperation<Args extends unknown[], Result>(
  descriptor: OperationContract,
): OperationBinding<Args, Result> {
  const contract = snapshot(descriptor);
  const bind = (fn: ValueHandler<Args, Result>) => operation(contract, fn);
  return Object.freeze(Object.assign(bind, { contract }));
}

export function defineCapability<
  const Id extends string,
  const Ops extends OperationBindings,
>(id: Id, operations: Ops): CapabilityBinding<Ops> & Ops & { readonly id: Id } {
  const members = Object.freeze({ ...operations });
  const ids = new Set<string>();
  for (const [name, operation] of Object.entries(members)) {
    if (
      name === "id" ||
      name === "operations" ||
      operation.contract.effect !== id
    )
      throw new TypeError(`Invalid member ${name} of capability ${id}`);
    if (ids.has(operation.contract.id))
      throw new TypeError("Duplicate operation " + operation.contract.id);
    ids.add(operation.contract.id);
  }
  return Object.freeze({ ...members, id, operations: members });
}

export function bindCapability(
  descriptor: CapabilityBinding,
  implementation: object = {},
): CapabilityGrant {
  const { id, operations } = descriptor;
  for (const name of Object.keys(implementation)) {
    if (!Object.hasOwn(operations, name))
      throw new TypeError(`Unknown operation ${name} on ${id}`);
  }
  const grants = Object.entries(operations).map(([key, bind]) => {
    const method =
      Object.hasOwn(implementation, key) && Reflect.get(implementation, key);
    if (typeof method !== "function")
      throw new TypeError(`Missing implementation for ${id}.${key}`);
    return bind(method.bind(implementation));
  });
  return { kind: "capability", id, operations: grants };
}

export function operation<Args extends unknown[], Result>(
  target: OperationBinding<Args, Result> | OperationContract,
  fn: ValueHandler<Args, Result>,
): OperationGrant;
export function operation(id: string, fn: EffectHandler): OperationGrant;
export function operation(
  target: OperationBinding<any[], any> | OperationContract | string,
  fn: (...args: any[]) => unknown,
): OperationGrant {
  if (typeof target === "string") return handler(target, fn);
  const contract = typeof target === "function" ? target.contract : target;
  if (typeof fn !== "function")
    throw new TypeError(`Missing handler for ${contract.id}`);
  const isVoid = contract.result.kind === "void";
  return handler(contract, (control, ...args) => {
    const resume = (value: unknown) =>
      control.resume(isVoid ? undefined : value);
    const value = fn(...args);
    // Accept promises from other realms without assimilating a DTO's "then".
    if (value && typeof value === "object" && "then" in value) {
      try {
        return Promise.prototype.then.call(value, resume);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
    return resume(value);
  });
}

export function handler<Args extends unknown[], Result>(
  target: OperationBinding<Args, Result>,
  fn: NoInfer<OperationHandler<Args, Result>>,
): OperationGrant;
export function handler(
  target: string | OperationContract,
  fn: EffectHandler,
): OperationGrant;
export function handler(
  target: string | OperationContract | OperationBinding<any[], any>,
  fn: EffectHandler,
): OperationGrant {
  const contract = typeof target === "function" ? target.contract : target;
  return typeof contract === "string"
    ? { kind: "operation", id: contract, handler: fn }
    : { kind: "operation", id: contract.id, contract, handler: fn };
}
