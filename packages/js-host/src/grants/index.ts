import { adapter, external } from "./adapters.js";
import { bindCapability, handler, operation } from "./operations.js";
import { exit, input, output, stderr, time } from "./standard.js";
import { Time } from "./standard.generated.js";
import type { Clock } from "../runtime/clock.js";
import type {
  CapabilityBinding,
  CapabilityGrant,
  CapabilityImplementation,
  OperationBindings,
} from "./types.js";

export const grant = Object.freeze({
  operation,
  handler,
  capability,
  external,
  adapter,
  input,
  output,
  stderr,
  exit,
  time,
});

export { defineCapability, defineOperation } from "./operations.js";
export { defineExternal } from "./adapters.js";
export * from "./standard.generated.js";
export type * from "./types.js";

function capability<Id extends string, Ops extends OperationBindings>(
  descriptor: CapabilityBinding<Ops> & { readonly id: Id },
  ...args: keyof Ops extends never
    ? [implementation?: never]
    : [
        implementation:
          | CapabilityImplementation<Ops>
          | (Id extends typeof Time.id ? Clock : never),
      ]
): CapabilityGrant {
  const [implementation] = args;
  if (
    descriptor.id === Time.id &&
    implementation &&
    "sleepMillis" in implementation
  )
    return time(implementation as Clock);
  return bindCapability(descriptor, implementation);
}
