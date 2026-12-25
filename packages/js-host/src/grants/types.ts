import type {
  VoydAdapterOperation,
  VoydExternalFunctionContract,
  VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import type { ExecutionLimits } from "./limits.generated.js";
import type { Clock } from "../runtime/clock.js";
import type { EffectControl, EffectHandler } from "../runtime/options.js";

/** A stable operation and its host-visible data contract, independent of the
 * module's local type numbers, source paths and overload labels. */
export type OperationContract = Readonly<
  VoydAdapterOperation & {
    mode: "tail" | "resume";
  }
>;

export type OperationGrant = Readonly<{
  kind: "operation";
  id: string;
  /** Exact-ID continuation handlers can also serve non-DTO operations. */
  contract?: OperationContract;
  handler: EffectHandler;
}>;

export type CapabilityGrant = Readonly<{
  kind: "capability";
  id: string;
  operations: readonly OperationGrant[];
  scheduleTask?: Clock["scheduleTask"];
}>;

export type Delegation = Readonly<{
  /** Explicit approvals for platform providers and marker capabilities. */
  capabilities?: readonly (string | { readonly id: string })[];
  /** Only these operations are available to a portable provider. */
  grants?: readonly (OperationGrant | CapabilityGrant)[];
}>;

export type ExternalGrant = Readonly<{
  kind: "external";
  adapter: VoydPackageAdapter;
  external: VoydExternalFunctionContract;
  delegation: Delegation;
}>;

export type AdapterGrant = Readonly<{
  kind: "adapter";
  functions: readonly ExternalGrant[];
}>;

export type Grant =
  | OperationGrant
  | CapabilityGrant
  | ExternalGrant
  | AdapterGrant;

export type ExternalSelector =
  | string
  | VoydExternalFunctionContract
  | ExternalBinding;
export type AdapterOptions = Delegation & {
  functions?: readonly ExternalSelector[];
};

export type ExternalBinding = {
  readonly contract: VoydExternalFunctionContract;
  (adapter: VoydPackageAdapter, options?: Delegation): ExternalGrant;
};

export type ValueHandler<Args extends unknown[], Result> = (
  ...args: Args
) => Result | Promise<Result>;

export type OperationHandler<Args extends unknown[], Result> = (
  control: Omit<EffectControl, "resume" | "tail"> & {
    resume(value: Result): unknown;
    tail(value: Result): unknown;
  },
  ...args: Args
) => unknown;

export type OperationBinding<Args extends unknown[], Result> = {
  readonly contract: OperationContract;
  (handler: ValueHandler<Args, Result>): OperationGrant;
};

export type OperationBindings = Readonly<
  Record<string, OperationBinding<any[], any>>
>;
export type CapabilityBinding<
  Ops extends OperationBindings = OperationBindings,
> = Readonly<{ id: string; operations: Ops }>;
export type CapabilityImplementation<Ops extends OperationBindings> = {
  readonly [Name in keyof Ops]: Parameters<Ops[Name]>[0];
};

export type { ExecutionLimits } from "./limits.generated.js";

export type SandboxOptions = Readonly<{
  isolation?: "worker";
  grants?: readonly Grant[];
  limits?: ExecutionLimits;
}>;
