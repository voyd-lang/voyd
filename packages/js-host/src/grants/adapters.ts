import {
  externalFunctionKey,
  isVoydPackageAdapter,
  type VoydExternalFunctionContract,
  type VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import { sameSchema, snapshot } from "./contracts.js";
import type {
  AdapterGrant,
  AdapterOptions,
  Delegation,
  ExternalBinding,
  ExternalGrant,
  ExternalSelector,
} from "./types.js";

export function defineExternal(
  descriptor: VoydExternalFunctionContract,
): ExternalBinding {
  const contract = snapshot(descriptor);
  const bind = (provider: VoydPackageAdapter, options?: Delegation) =>
    external(contract, provider, options);
  return Object.freeze(Object.assign(bind, { contract }));
}

/** Shorthand selects pure functions. Explicit function lists never silently
 * narrow or widen a request. Every selected method needs its own full row. */
export function adapter(
  provider: VoydPackageAdapter,
  options: AdapterOptions = {},
): AdapterGrant {
  if (!isVoydPackageAdapter(provider)) throw new TypeError("Invalid adapter");
  const { functions, ...delegation } = options;
  const approved = approvals(provider, delegation);
  if (functions !== undefined && !Array.isArray(functions))
    throw new TypeError("Expected a list of external functions");
  const methods =
    functions === undefined
      ? provider.contract.functions.filter((fn) =>
          fn.capabilities.every((id) => approved.has(id)),
        )
      : functions.map((selector) => select(provider, selector));
  return {
    kind: "adapter",
    functions: methods.map((fn) => permit(provider, fn, delegation)),
  };
}

export function external(
  selector: ExternalSelector,
  provider: VoydPackageAdapter,
  options: Delegation = {},
): ExternalGrant {
  if (!isVoydPackageAdapter(provider)) throw new TypeError("Invalid adapter");
  return permit(provider, select(provider, selector), options);
}

function permit(
  adapter: VoydPackageAdapter,
  external: VoydExternalFunctionContract,
  delegation: Delegation,
): ExternalGrant {
  const ids = approvals(adapter, delegation);
  for (const id of external.capabilities) {
    if (!ids.has(id))
      throw new TypeError(
        `Missing capability ${id} for ${external.functionName}`,
      );
  }
  return { kind: "external", adapter, external, delegation };
}

export function approvals(
  adapter: Pick<VoydPackageAdapter, "transport">,
  options: Delegation,
) {
  for (const key of Object.keys(options))
    if (key !== "capabilities" && key !== "grants")
      throw new TypeError("Unknown adapter option " + key);
  const { capabilities = [], grants = [] } = options;
  if (!Array.isArray(capabilities) || !Array.isArray(grants))
    throw new TypeError("Expected lists of adapter capabilities and grants");
  const ids = new Set<string>();
  for (const entry of capabilities) {
    const id = typeof entry === "string" ? entry : entry?.id;
    if (typeof id !== "string" || !id.trim())
      throw new TypeError("Expected a capability ID");
    ids.add(id);
  }
  // One operation can satisfy a portable port, but never authorizes
  // arbitrary platform code claiming the same capability.
  for (const grant of grants) {
    if (grant.kind !== "operation" && grant.kind !== "capability")
      throw new TypeError(
        "Adapters can only receive capability and operation grants",
      );
    if (grant.kind === "capability") ids.add(grant.id);
    else if (adapter.transport === "component" && grant.contract)
      ids.add(grant.contract.effect);
  }
  return ids;
}

export function select(
  adapter: VoydPackageAdapter,
  selector: ExternalSelector,
): VoydExternalFunctionContract {
  const expected =
    typeof selector === "function" ? selector.contract : selector;
  const id =
    typeof expected === "string"
      ? expected
      : externalFunctionKey(expected.interfaceId, expected.functionName);
  const qualified = typeof expected !== "string" || id.includes("::");
  const matches = adapter.contract.functions.filter(
    (fn) =>
      (qualified
        ? externalFunctionKey(fn.interfaceId, fn.functionName)
        : fn.functionName) === id,
  );
  if (matches.length !== 1)
    throw new TypeError(`Expected exactly one adapter function for ${id}`);
  const actual = matches[0]!;
  if (
    typeof expected !== "string" &&
    !sameDeclaration(actual, expected, adapter.transport === "component")
  )
    throw new TypeError(`Adapter contract mismatch for ${id}`);
  return actual;
}

export function sameDeclaration(
  actual: VoydExternalFunctionContract,
  expected: VoydExternalFunctionContract,
  portable: boolean,
) {
  const { operations, ...signature } = actual;
  const { operations: required, ...declaration } = expected;
  return (
    (!portable || sameSchema(operations, required)) &&
    sameSchema(signature, declaration)
  );
}
