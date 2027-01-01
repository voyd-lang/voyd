import { sameDeclaration } from "../grants/adapters.js";
import type { OperationTable } from "../grants/policy.js";
import { sameSchema } from "../grants/contracts.js";
import {
  canonicalCapabilityIds,
  externalFunctionKey,
  type VoydExternalFunction,
  type VoydExternalFunctionContract,
  type VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import {
  componentEntry,
  type ComponentInvoke,
} from "@voyd-lang/package-adapter/runtime";
import type { Artifact, Site } from "../contract.js";
import { dtoSchema, fromHost, toHost } from "../data.js";
import { UnhandledCapabilityError } from "./errors.js";
import type { Invocation } from "./machine.js";
import { performAdapterOperation } from "./host-call.js";
import { discardPromise, waitFor } from "./suspension.js";

/** The same contract is used for generating an adapter and validating it. */
export function externalContracts(
  artifact: Artifact,
): VoydExternalFunctionContract[] {
  const entries = new Map<string, VoydExternalFunctionContract>();
  for (const site of artifact.sites) {
    if (!site.operation?.external) continue;
    const fn = contractFor(artifact, site);
    const key = externalFunctionKey(fn.interfaceId, fn.functionName);
    const other = entries.get(key);
    if (other && !sameSchema(fn, other))
      throw new TypeError(`Conflicting contracts for ${key}`);
    entries.set(key, fn);
  }
  return [...entries.values()];
}

export function external(
  ctx: Invocation,
  site: Site,
  args: unknown[],
): unknown {
  const { binding, operations } = grant(ctx, site);
  return invoke({ ctx, binding, operations, args });
}

/** Synchronous Wasm imports have a live argument vector. Resolve grants
 * before accessing it. Only a method with its own checked component codec
 * can bypass the generic DTO graph conversion. */
export function externalSync(ctx: Invocation, site: Site, vector: unknown) {
  const { binding, operations } = grant(ctx, site);
  const { bridge } = ctx.machine;
  if (binding.component) {
    const plan = bridge.component(site.operation!);
    if (plan) return plan(binding.component, vector);
  }
  const args =
    bridge.readScalarArguments(site.operation!.params, vector) ??
    bridge.readArgs(vector);
  return bridge.pack(invoke({ ctx, binding, operations, args }), site.type);
}

type Binding = {
  contract: VoydExternalFunctionContract;
  call: VoydExternalFunction;
  portable: boolean;
  component?: ComponentInvoke;
  site: Site;
};

// Sites are decoded from the deeply frozen Wasm metadata. Cache type
// comparisons, never the current request's set of grants.
type Link = {
  expected: VoydExternalFunctionContract;
  checked: WeakMap<VoydPackageAdapter, Binding>;
};
const sites = new WeakMap<Site, Link>();

function grant(ctx: Invocation, site: Site) {
  let link = sites.get(site);
  if (!link) {
    link = {
      expected: contractFor(ctx.artifact, site),
      checked: new WeakMap(),
    };
    sites.set(site, link);
  }
  const { expected } = link;
  const operation = site.operation!;
  const key = externalFunctionKey(expected.interfaceId, expected.functionName);
  const { policy } = ctx.scope.grants;
  policy?.checkSite?.(operation);
  const approval = policy?.externals.get(key);
  if (!approval)
    throw new UnhandledCapabilityError(
      `Expected exactly one granted adapter for ${key}`,
      site.span,
      { operation },
    );
  const binding = resolveAdapter(link, approval.adapter, site);
  const { operations } = approval;
  if (expected.kind === "async") ctx.requireAsync(site);
  return { binding, operations };
}

function invoke({
  ctx,
  binding,
  operations,
  args,
}: {
  ctx: Invocation;
  binding: Binding;
  operations: OperationTable;
  args: unknown[];
}) {
  const { contract: expected, call: fn, site } = binding;
  const operation = site.operation!;
  const values = operation.params.map((type, index) =>
    toHost(ctx, type, args[index]),
  );
  const convert = (value: unknown) => fromHost(ctx, operation.result, value);
  if (binding.portable && expected.operations) {
    return invokePortable({ ctx, binding, operations, values }).then(convert);
  }
  const result = fn.apply({ signal: ctx.signal }, values as never[]);
  if (expected.kind === "async") {
    const pending = waitFor(ctx, result);
    return pending ? pending.then(convert) : convert(result);
  }
  if (discardPromise(result)) {
    throw new TypeError(
      `Synchronous external ${expected.functionName} returned a promise`,
    );
  }
  return convert(result);
}

/** A portable call borrows its declared ports only until it settles. A
 * retained invocation context must never become a reusable grant. */
async function invokePortable({
  ctx,
  binding,
  operations,
  values,
}: {
  ctx: Invocation;
  binding: Binding;
  operations: OperationTable;
  values: unknown[];
}) {
  const { site, contract, call } = binding;
  let active = true;
  const perform = (index: number, args: unknown[]) => {
    if (!active) throw new TypeError("Inactive adapter operation");
    const port = site.operation?.ports?.[index];
    if (
      !Number.isSafeInteger(index) ||
      !port ||
      !contract.capabilities.includes(port.effect)
    )
      throw new TypeError("Undeclared portable operation");
    return performAdapterOperation({
      ctx,
      site: { ...site, op: "perform", operation: port },
      via: site.operation!.id,
      args,
      operations,
    });
  };
  try {
    const context = { signal: ctx.signal, perform };
    const result = call.apply(context, values as never[]);
    const pending = waitFor(ctx, result);
    return pending ? await pending : result;
  } finally {
    active = false;
  }
}

function resolveAdapter(
  { expected, checked }: Link,
  adapter: VoydPackageAdapter,
  site: Site,
) {
  const { interfaceId, functionName } = expected;
  const cached = checked.get(adapter);
  if (cached) return cached;
  const fn = adapter.contract.functions.find(
    (entry) =>
      entry.interfaceId === interfaceId && entry.functionName === functionName,
  );
  const portable = adapter.transport === "component";
  if (!fn || !sameDeclaration(fn, expected, portable))
    throw new TypeError(
      `Adapter contract mismatch for ${externalFunctionKey(interfaceId, functionName)}`,
    );
  const call = adapter.implementation[interfaceId][functionName];
  const entry = componentEntry(call);
  const binding = {
    contract: expected,
    portable,
    call,
    site,
    component:
      entry && sameSchema(entry.contract, expected) ? entry.invoke : undefined,
  };
  checked.set(adapter, binding);
  return binding;
}

function contractFor(
  { types }: Artifact,
  site: Site,
): VoydExternalFunctionContract {
  const op = site.operation!;
  if (!op.effects)
    throw new WebAssembly.LinkError(
      `Missing required capabilities for ${op.label}`,
    );
  const capabilities = canonicalCapabilityIds(op.effects);
  return {
    kind: capabilities.length ? "async" : "sync",
    interfaceId: op.external!,
    functionName: site.name!,
    capabilities,
    ...(op.ports?.length && {
      operations: op.ports.map((port) => ({
        id: port.id,
        effect: port.effect,
        params: port.params.map((type) => dtoSchema(types, type)),
        result: dtoSchema(types, port.result),
      })),
    }),
    params: op.params.map((type) => dtoSchema(types, type)),
    result: dtoSchema(types, op.result),
  };
}
