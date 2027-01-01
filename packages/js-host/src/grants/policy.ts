import {
  externalFunctionKey,
  isVoydPackageAdapter,
  restrictVoydPackageAdapter,
  type VoydPackageAdapter,
  type VoydExternalFunctionContract,
} from "@voyd-lang/package-adapter";
import { isVerifiedAdapter } from "@voyd-lang/package-adapter/runtime";
import type { Operation } from "@voyd-lang/lib/abi.js";
import type { Clock } from "../runtime/clock.js";
import { approvals, select } from "./adapters.js";
import { Sleep } from "./standard.generated.js";
import { executionLimitRules } from "./limits.generated.js";
import type {
  CapabilityGrant,
  ExecutionLimits,
  ExternalGrant,
  Grant,
  OperationGrant,
  SandboxOptions,
} from "./types.js";

export type OperationTable = ReadonlyMap<string, OperationGrant>;
export type ApprovedExternal = {
  readonly adapter: VoydPackageAdapter;
  readonly external: VoydExternalFunctionContract;
  readonly operations: OperationTable;
};
export type ResolvedPolicy = {
  /** Scope restrictions apply to the actual call site as well as the
   * installed descriptors, even with cached links or delegated handlers. */
  readonly checkSite?: (operation: Operation) => void;
  readonly operations: OperationTable;
  readonly externals: ReadonlyMap<string, ApprovedExternal>;
  readonly limits: ExecutionLimits;
  readonly yieldTask?: (signal: AbortSignal) => Promise<void>;
};

/** Keep all maps private to the host. A sandbox can share the result across
 * runs, but counters, continuations and adapter calls belong to one run. */
export function resolvePolicy(options: SandboxOptions = {}): ResolvedPolicy {
  const { grants: entries = [], limits } = options;
  if (!Array.isArray(entries)) throw new TypeError("Expected a grant list");
  const direct = operationsFor(entries.filter(isOperationGroup));
  const externals = new Map<string, ApprovedExternal>();
  const providers = new Map<string, VoydPackageAdapter>();
  const snapshots = new Map<VoydPackageAdapter, VoydPackageAdapter>();
  function snapshot(provider: VoydPackageAdapter) {
    const cached = snapshots.get(provider);
    if (cached) return cached;
    if (!isVoydPackageAdapter(provider)) throw new TypeError("Invalid adapter");
    const frozen = isVerifiedAdapter(provider)
      ? provider
      : restrictVoydPackageAdapter(
          provider,
          provider.contract.interfaces.map((entry) => entry.interfaceId),
        );
    snapshots.set(provider, frozen);
    return frozen;
  }
  function add(binding: ApprovedExternal) {
    const { interfaceId, functionName } = binding.external;
    const key = externalFunctionKey(interfaceId, functionName);
    if (
      providers.has(interfaceId) &&
      providers.get(interfaceId) !== binding.adapter
    )
      throw new TypeError(
        "Expected exactly one granted adapter for " + interfaceId,
      );
    providers.set(interfaceId, binding.adapter);
    if (externals.has(key))
      throw new TypeError("Duplicate external grant for " + key);
    externals.set(key, binding);
  }
  function allow(entry: ExternalGrant) {
    if (entry.kind !== "external")
      throw new TypeError("Expected an external grant");
    const adapter = snapshot(entry.adapter);
    const external = select(adapter, entry.external);
    const approved = approvals(adapter, entry.delegation);
    const missing = external.capabilities.find((id) => !approved.has(id));
    if (missing)
      throw new TypeError(
        `Missing capability ${missing} for ${external.functionName}`,
      );
    const { operations } = operationsFor(entry.delegation.grants ?? []);
    add({ adapter, external, operations });
  }
  for (const entry of entries) {
    if (isOperationGroup(entry)) continue;
    if (entry.kind === "external") allow(entry);
    else if (entry.kind === "adapter") entry.functions.forEach(allow);
    else throw new TypeError("Unknown Voyd grant");
  }
  return Object.freeze({ ...direct, externals, limits: checkedLimits(limits) });
}

function isOperationGroup(
  grant: Grant,
): grant is OperationGrant | CapabilityGrant {
  return grant.kind === "operation" || grant.kind === "capability";
}

function operationsFor(entries: readonly (OperationGrant | CapabilityGrant)[]) {
  const operations = new Map<string, OperationGrant>();
  const capabilities = new Set<string>();
  let scheduleTask: Clock["scheduleTask"];
  const add = (op: OperationGrant, owner?: string) => {
    const { id, contract, handler } = op;
    if (
      op.kind !== "operation" ||
      typeof id !== "string" ||
      !id ||
      typeof handler !== "function"
    )
      throw new TypeError("Invalid operation grant");
    if (
      (contract && (contract.id !== id || !contract.effect)) ||
      (owner && owner !== contract?.effect)
    )
      throw new TypeError("Invalid operation contract for " + id);
    if (operations.has(id))
      throw new TypeError("Duplicate operation grant for " + id);
    operations.set(id, {
      kind: "operation",
      id,
      handler,
      contract: contract && structuredClone(contract),
    });
  };
  for (const item of entries) {
    if (item.kind === "operation") {
      add(item);
      continue;
    }
    if (item.kind !== "capability" || typeof item.id !== "string" || !item.id)
      throw new TypeError("Expected a capability or operation grant");
    if (capabilities.has(item.id))
      throw new TypeError("Duplicate capability grant for " + item.id);
    capabilities.add(item.id);
    item.operations.forEach((op) => add(op, item.id));
    if (item.scheduleTask) {
      if (scheduleTask || item.id !== Sleep.id)
        throw new TypeError("Invalid task scheduler");
      scheduleTask = item.scheduleTask;
    }
  }
  const schedule = scheduleTask;
  const yieldTask = schedule
    ? (signal: AbortSignal) =>
        new Promise<void>((wake) => {
          schedule(wake, signal);
        })
    : undefined;
  return { operations, yieldTask };
}

export function isExecutionLimit(key: string): key is keyof ExecutionLimits {
  return Object.hasOwn(executionLimitRules, key);
}

export type HttpExecutionLimits = {
  readonly [K in keyof ExecutionLimits]?: (typeof executionLimitRules)[K]["http"] extends true
    ? ExecutionLimits[K]
    : never;
};

/** Narrow already validated limits without silently dropping a restriction. */
export function assertHttpLimits(
  limits: ExecutionLimits,
): asserts limits is HttpExecutionLimits {
  for (const key of Object.keys(limits)) {
    if (!isExecutionLimit(key) || !executionLimitRules[key].http)
      throw new TypeError(
        "Execution limit " +
          key +
          " is unsupported on an HTTP listener or request",
      );
  }
}

function checkedLimits(limits: ExecutionLimits = {}): ExecutionLimits {
  if (!limits || typeof limits !== "object" || Array.isArray(limits))
    throw new TypeError("Expected execution limits");
  const snapshot = { ...limits };
  for (const [key, value] of Object.entries(snapshot)) {
    if (!isExecutionLimit(key))
      throw new TypeError("Unsupported execution limit " + key);
    const { min, max } = executionLimitRules[key];
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw new RangeError("Invalid execution limit " + key);
  }
  return Object.freeze(snapshot);
}
