import { canonicalSchema, type VoydDtoSchema } from "./schema.js";

export type {
  VoydDtoSchema,
  VoydDtoFieldSchema,
  VoydDtoVariantSchema,
} from "./schema.js";

export const VOYD_PACKAGE_ADAPTER_ABI = 1 as const;

export type VoydAdapterOperation = {
  id: string;
  effect: string;
  params: readonly VoydDtoSchema[];
  result: VoydDtoSchema;
};

export type VoydExternalFunctionContract = {
  operations?: readonly VoydAdapterOperation[];
  kind: "sync" | "async";
  interfaceId: string;
  functionName: string;
  /** Required host capability IDs. Pure functions declare an empty list. */
  capabilities: readonly string[];
  params: readonly VoydDtoSchema[];
  result: VoydDtoSchema;
};

export type VoydPackageAdapterContract = {
  abiVersion: typeof VOYD_PACKAGE_ADAPTER_ABI;
  packageName: string;
  interfaces: readonly VoydExternalInterfaceContract[];
  functions: readonly VoydExternalFunctionContract[];
};

export type VoydPackageAdapterContractInput = Omit<
  VoydPackageAdapterContract,
  "interfaces"
> & { interfaces?: readonly VoydExternalInterfaceContract[] };

export type VoydExternalInterfaceContract = {
  interfaceId: string;
  /** Fingerprint of every function in this versioned interface. */
  fingerprint: string;
};

/** Cancellation belongs to the current invocation. */
export type VoydPackageAdapterInvocationContext = Readonly<{
  signal?: AbortSignal;
}>;

export type VoydExternalFunction = (
  this: VoydPackageAdapterInvocationContext,
  ...args: never[]
) => unknown;

export type VoydPackageAdapterImplementation = Readonly<
  Record<string, Readonly<Record<string, VoydExternalFunction>>>
>;

export type VoydPackageAdapter = Readonly<{
  kind: "voyd-package-adapter";
  transport?: "component";
  contract: VoydPackageAdapterContract;
  implementation: VoydPackageAdapterImplementation;
}>;

// Only descriptors created and deeply frozen here may skip revalidation.
const verified = new WeakSet<VoydPackageAdapter>();

export function isVerifiedAdapter(adapter: VoydPackageAdapter): boolean {
  return verified.has(adapter);
}

export const defineVoydPackageAdapter = (
  input: VoydPackageAdapterContractInput,
  implementation: VoydPackageAdapterImplementation,
): VoydPackageAdapter => {
  return defineProvider(input, implementation);
};

export function defineProvider(
  input: VoydPackageAdapterContractInput,
  implementation: VoydPackageAdapterImplementation,
  transport?: "component",
): VoydPackageAdapter {
  const contract = checkedContract(input);
  validateImplementation(contract, implementation);
  const adapter = Object.freeze({
    kind: "voyd-package-adapter" as const,
    ...(transport && { transport }),
    contract: deepFreeze(contract),
    implementation: deepFreeze(implementation),
  });
  verified.add(adapter);
  return adapter;
}

const validateImplementation = (
  contract: VoydPackageAdapterContract,
  implementation: VoydPackageAdapterImplementation,
) => {
  if (
    !implementation ||
    typeof implementation !== "object" ||
    Array.isArray(implementation)
  ) {
    throw new TypeError(
      "Expected an adapter implementation keyed by interface ID",
    );
  }
  const expected = new Set(
    contract.functions.map(({ interfaceId, functionName }) =>
      externalFunctionKey(interfaceId, functionName),
    ),
  );
  const actual = new Set<string>();
  const interfaces = new Set(
    contract.interfaces.map((item) => item.interfaceId),
  );
  Object.entries(implementation).forEach(([interfaceId, functions]) => {
    if (!interfaces.has(interfaceId)) {
      throw new Error(
        `Voyd package adapter ${contract.packageName} implements unknown interface ${interfaceId}`,
      );
    }
    Object.entries(functions).forEach(([functionName, fn]) => {
      if (typeof fn !== "function") {
        throw new TypeError(
          `Voyd package adapter ${contract.packageName} ${externalFunctionKey(interfaceId, functionName)} must be a function`,
        );
      }
      const key = externalFunctionKey(interfaceId, functionName);
      if (!expected.has(key)) {
        throw new Error(
          `Voyd package adapter ${contract.packageName} implements unknown external function ${key}`,
        );
      }
      actual.add(key);
    });
  });
  const missing = [...expected].filter((key) => !actual.has(key));
  if (missing.length > 0) {
    throw new Error(
      `Voyd package adapter ${contract.packageName} is missing external functions: ${missing.join(", ")}`,
    );
  }
};

/** Limit both the visible contract and executable code to the granted interfaces.
 * Keep each original fingerprint so a bad declaration fails during validation. */
export const restrictVoydPackageAdapter = (
  adapter: VoydPackageAdapter,
  interfaceIds: readonly string[],
): VoydPackageAdapter => {
  const allowed = new Set(interfaceIds);
  const { contract, implementation } = adapter;
  const granted = ({ interfaceId }: { interfaceId: string }) =>
    allowed.has(interfaceId);
  return defineProvider(
    {
      packageName: contract.packageName,
      abiVersion: contract.abiVersion,
      functions: contract.functions.filter(granted),
      interfaces: contract.interfaces.filter(granted),
    },
    Object.fromEntries(
      Object.entries(implementation).filter(([id]) => allowed.has(id)),
    ),
    adapter.transport,
  );
};

/** Effect rows are sets. Canonicalize before comparing independently built
 * contracts and never infer requirements from the host's supplied grants. */
export function canonicalCapabilityIds(ids: readonly string[]): string[] {
  if (!Array.isArray(ids))
    throw new TypeError("Expected a list of required capabilities");
  for (const id of ids) {
    if (typeof id !== "string" || !id.trim())
      throw new TypeError("Expected a nonempty capability ID");
  }
  return [...new Set(ids)].sort();
}

export const voydInterfaceFingerprint = (
  functions: readonly VoydExternalFunctionContract[],
): string => {
  const canonical = [...functions]
    .sort((left, right) =>
      left.functionName < right.functionName
        ? -1
        : left.functionName > right.functionName
          ? 1
          : 0,
    )
    .map(
      ({ kind, functionName, capabilities, params, result, operations }) => ({
        kind,
        functionName,
        capabilities: canonicalCapabilityIds(capabilities),
        params: params.map(canonicalSchema),
        result: canonicalSchema(result),
        operations: operations?.map(({ id, effect, params, result }) => ({
          id,
          effect,
          params: params.map(canonicalSchema),
          result: canonicalSchema(result),
        })),
      }),
    );
  return stableHash(JSON.stringify(canonical));
};

const interfaceContractsFor = (
  functions: readonly VoydExternalFunctionContract[],
): VoydExternalInterfaceContract[] => {
  const ids = [
    ...new Set(functions.map(({ interfaceId }) => interfaceId)),
  ].sort();
  return ids.map((interfaceId) => ({
    interfaceId,
    fingerprint: voydInterfaceFingerprint(
      functions.filter((fn) => fn.interfaceId === interfaceId),
    ),
  }));
};

export const isVoydPackageAdapter = (
  value: unknown,
): value is VoydPackageAdapter => {
  if (typeof value !== "object" || value === null) return false;
  if (verified.has(value as VoydPackageAdapter)) return true;
  const { kind, contract, implementation } =
    value as Partial<VoydPackageAdapter>;
  if (kind !== "voyd-package-adapter" || !contract || !implementation)
    return false;
  try {
    if (!Array.isArray(contract.interfaces)) return false;
    checkedContract(contract);
    validateImplementation(contract, implementation);
    return true;
  } catch {
    return false;
  }
};

export const checkedContract = (
  contract: VoydPackageAdapterContractInput,
): VoydPackageAdapterContract => {
  if (contract.abiVersion !== VOYD_PACKAGE_ADAPTER_ABI) {
    throw new Error(
      `Unsupported Voyd package adapter ABI ${String(contract.abiVersion)}; expected ${VOYD_PACKAGE_ADAPTER_ABI}`,
    );
  }
  if (!contract.packageName.trim()) {
    throw new Error("Voyd package adapter contract requires a packageName");
  }
  if (!Array.isArray(contract.functions))
    throw new TypeError("Expected adapter functions");
  const keys = contract.functions.map(({ kind, interfaceId, functionName }) => {
    if (!/^[^\s@]+@(?:0|[1-9]\d*)$/.test(interfaceId) || !functionName.trim()) {
      throw new Error(
        "Voyd external functions require a versioned interfaceId and functionName",
      );
    }
    if (kind !== "sync" && kind !== "async") {
      throw new Error(
        `Voyd external function ${externalFunctionKey(interfaceId, functionName)} requires a sync or async kind`,
      );
    }
    return externalFunctionKey(interfaceId, functionName);
  });
  if (new Set(keys).size !== keys.length) {
    throw new Error(
      `Voyd package adapter ${contract.packageName} contains duplicate external functions`,
    );
  }
  const functions = contract.functions.map((fn) => ({
    ...fn,
    capabilities: canonicalCapabilityIds(fn.capabilities),
  }));
  for (const fn of functions) {
    if (fn.operations === undefined) continue;
    const ids = new Set<string>();
    if (
      !Array.isArray(fn.operations) ||
      !fn.operations.length ||
      fn.kind !== "async"
    )
      throw new TypeError("Invalid portable operation table");
    for (const op of fn.operations) {
      if (
        typeof op.id !== "string" ||
        !op.id.trim() ||
        ids.has(op.id) ||
        !fn.capabilities.includes(op.effect)
      )
        throw new TypeError("Invalid or duplicate portable operation");
      ids.add(op.id);
    }
  }
  const interfaces = interfaceContractsFor(functions);
  if (contract.interfaces !== undefined) {
    const supplied = new Map(
      contract.interfaces.map(({ interfaceId, fingerprint }) => [
        interfaceId,
        fingerprint,
      ]),
    );
    if (
      supplied.size !== contract.interfaces.length ||
      supplied.size !== interfaces.length
    ) {
      throw new Error(
        `Voyd package adapter ${contract.packageName} requires one unique fingerprint per interface`,
      );
    }
    for (const { interfaceId, fingerprint } of interfaces) {
      if (supplied.get(interfaceId) !== fingerprint) {
        throw new Error(
          `Voyd package adapter ${contract.packageName} has an invalid fingerprint for ${interfaceId}`,
        );
      }
    }
  }
  return { ...contract, functions, interfaces };
};

export function externalFunctionKey(
  interfaceId: string,
  functionName: string,
): string {
  return `${interfaceId}::${functionName}`;
}

const deepFreeze = <T>(value: T, seen = new WeakSet<object>()): T => {
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  Object.values(value).forEach((child) => deepFreeze(child, seen));
  return Object.freeze(value);
};

const stableHash = (value: string): string => {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    left = Math.imul(left ^ code, 0x01000193);
    right = Math.imul(right ^ code, 0x85ebca6b);
  }
  return `${(left >>> 0).toString(16).padStart(8, "0")}${(right >>> 0).toString(16).padStart(8, "0")}`;
};
