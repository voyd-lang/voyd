import { adapter, external } from "./adapters.js";
import { bindCapability, handler, operation } from "./operations.js";
import {
  clock,
  sleep,
  exit,
  input,
  inputBytes,
  output,
  outputBytes,
  stderr,
  time,
} from "./standard.js";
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
  inputBytes,
  output,
  outputBytes,
  stderr,
  exit,
  clock,
  sleep,
  time,
});

export { defineCapability, defineOperation } from "./operations.js";
export { defineExternal } from "./adapters.js";
export * from "./standard.generated.js";
export type * from "./types.js";

function capability<Ops extends OperationBindings>(
  descriptor: CapabilityBinding<Ops>,
  ...args: keyof Ops extends never
    ? [implementation?: never]
    : [implementation: CapabilityImplementation<Ops>]
): CapabilityGrant {
  return bindCapability(descriptor, args[0]);
}
