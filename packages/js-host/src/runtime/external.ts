import {
  canonicalCapabilityIds,
  externalFunctionKey,
  isVoydPackageAdapter,
  type VoydExternalFunction,
  type VoydExternalFunctionContract,
  type VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import {
  componentEntry,
  isVerifiedAdapter,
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
  return invoke(ctx, grant(ctx, site), args);
}

/** Synchronous Wasm imports have a live argument vector. Resolve grants
 * before accessing it. Only a method with its own checked component codec
 * can bypass the generic DTO graph conversion. */
export function externalSync(ctx: Invocation, site: Site, vector: unknown) {
  const binding = grant(ctx, site);
  const { bridge } = ctx.machine;
  if (binding.component) {
    const plan = bridge.component(site.operation!);
    if (plan) return plan(binding.component, vector);
  }
  const args =
    bridge.readScalarArguments(site.operation!.params, vector) ??
    bridge.readArgs(vector);
  return bridge.pack(invoke(ctx, binding, args), site.type);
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

function grant(ctx: Invocation, site: Site): Binding {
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
  const { adapters = [], capabilities = [] } = ctx.scope.grants;
  const binding = resolveAdapter(link, adapters, site);
  for (const effect of expected.capabilities) {
    if (!capabilities.includes(effect)) {
      throw new UnhandledCapabilityError(
        `Missing capability ${effect} for ${expected.functionName}`,
        site.span,
        { operation, missingCapability: effect },
      );
    }
  }
  if (expected.kind === "async") ctx.requireAsync(site);
  return binding;
}

function invoke(ctx: Invocation, binding: Binding, args: unknown[]) {
  const { contract: expected, call: fn, site } = binding;
  const operation = site.operation!;
  const values = operation.params.map((type, index) =>
    toHost(ctx, type, args[index]),
  );
  const result = fn.apply(
    {
      signal: ctx.signal,
      ...(binding.portable &&
        expected.operations && {
          perform: (index: number, args: unknown[]) => {
            const port = operation.ports?.[index];
            if (
              !Number.isSafeInteger(index) ||
              !port ||
              !expected.capabilities.includes(port.effect)
            )
              throw new TypeError("Undeclared portable operation");
            return performAdapterOperation(
              ctx,
              { ...site, op: "perform", operation: port },
              args,
            );
          },
        }),
    },
    values as never[],
  );
  const convert = (value: unknown) => fromHost(ctx, operation.result, value);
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

function resolveAdapter(
  { expected, checked }: Link,
  adapters: readonly VoydPackageAdapter[],
  site: Site,
) {
  const { interfaceId, functionName } = expected;
  let adapter: VoydPackageAdapter | undefined;
  for (const candidate of adapters) {
    if (!isVoydPackageAdapter(candidate))
      throw new TypeError(`Invalid adapter for ${interfaceId}`);
    if (
      !candidate.contract.interfaces.some((p) => p.interfaceId === interfaceId)
    )
      continue;
    if (adapter) {
      adapter = undefined;
      break;
    }
    adapter = candidate;
  }
  if (!adapter)
    throw new UnhandledCapabilityError(
      `Expected exactly one granted adapter for ${externalFunctionKey(interfaceId, functionName)}`,
      site.span,
      { operation: site.operation },
    );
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
  if (isVerifiedAdapter(adapter)) checked.set(adapter, binding);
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

function sameDeclaration(
  actual: VoydExternalFunctionContract,
  expected: VoydExternalFunctionContract,
  portable: boolean,
) {
  const { operations, ...signature } = actual;
  const { operations: required, ...declaration } = expected;
  return (
    (!portable || sameSchema(operations, required)) &&
    sameSchema(
      {
        ...signature,
        capabilities: canonicalCapabilityIds(signature.capabilities),
      },
      declaration,
    )
  );
}

// Field order is significant. Object property insertion order is not.
function sameSchema(a: unknown, b: unknown): boolean {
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
