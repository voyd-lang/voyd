import {
  canonicalCapabilityIds,
  externalFunctionKey,
  isVoydPackageAdapter,
  type VoydExternalFunctionContract,
  type VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import type { Artifact, Site } from "../contract.js";
import { dtoSchema, fromHost, toHost } from "../data.js";
import { UnhandledCapabilityError } from "./errors.js";
import type { Invocation } from "./machine.js";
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
  const expected = contractFor(ctx.artifact, site);
  const operation = site.operation!;
  const { adapters = [], capabilities = [] } = ctx.scope.grants;
  const { interfaceId, functionName } = expected;
  const adapter = resolveAdapter(expected, adapters, site);
  for (const effect of expected.capabilities) {
    if (!capabilities.includes(effect)) {
      throw new UnhandledCapabilityError(
        `Missing capability ${effect} for ${functionName}`,
        site.span,
        { operation, missingCapability: effect },
      );
    }
  }
  if (expected.kind === "async") ctx.requireAsync(site);
  const values = operation.params.map((type, index) =>
    toHost(ctx, type, args[index]),
  );
  const fn = adapter.implementation[interfaceId][functionName];
  const result = fn.apply({ signal: ctx.signal }, values as never[]);
  const convert = (value: unknown) => fromHost(ctx, operation.result, value);
  if (expected.kind === "async") {
    const pending = waitFor(ctx, result);
    return pending ? pending.then(convert) : convert(result);
  }
  if (discardPromise(result)) {
    throw new TypeError(
      `Synchronous external ${functionName} returned a promise`,
    );
  }
  return convert(result);
}

function resolveAdapter(
  expected: VoydExternalFunctionContract,
  adapters: readonly VoydPackageAdapter[],
  site: Site,
) {
  const { interfaceId, functionName } = expected;
  const key = externalFunctionKey(interfaceId, functionName);
  const candidates = adapters.filter((adapter) => {
    if (!isVoydPackageAdapter(adapter))
      throw new TypeError(`Invalid adapter for ${interfaceId}`);
    return adapter.contract.interfaces.some(
      (provider) => provider.interfaceId === interfaceId,
    );
  });
  if (candidates.length !== 1) {
    throw new UnhandledCapabilityError(
      `Expected exactly one granted adapter for ${key}`,
      site.span,
      { operation: site.operation },
    );
  }
  const [adapter] = candidates;
  const fn = adapter.contract.functions.find(
    (entry) =>
      entry.interfaceId === interfaceId && entry.functionName === functionName,
  );
  if (
    !fn ||
    !sameSchema(
      { ...fn, capabilities: canonicalCapabilityIds(fn.capabilities) },
      expected,
    )
  )
    throw new TypeError(`Adapter contract mismatch for ${key}`);
  return adapter;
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
    params: op.params.map((type) => dtoSchema(types, type)),
    result: dtoSchema(types, op.result),
  };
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
