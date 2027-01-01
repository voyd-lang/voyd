import {
  CollectionRead,
  CollectionWrite,
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  VersionedScan,
  grant,
  type CapabilityBinding,
  type CapabilityGrant,
} from "@voyd-lang/js-host";

/** Snapshot the read group(s) and the final write group independently of
 * the legacy tuples a caller can destructure or reorder. */
export function storageGrants<K extends keyof StorageAccess>(
  groups: Record<K, readonly CapabilityGrant[]>,
) {
  const available = new Map<string, readonly CapabilityGrant[]>();
  for (const lifetime of Object.keys(groups) as K[]) {
    const expected = bindings[lifetime];
    const supplied = groups[lifetime];
    if (supplied.length !== expected.length)
      throw new TypeError("Unexpected storage grants for " + lifetime);
    available.set(
      lifetime,
      expected.map((binding, i) => snapshot(binding, supplied[i])),
    );
  }
  return (access: Pick<StorageAccess, K>): CapabilityGrant[] => {
    if (
      !access ||
      typeof access !== "object" ||
      Array.isArray(access) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(access)) ||
      Object.keys(access).some((k) => !available.has(k))
    )
      throw new TypeError("Unknown storage lifetime");
    const result: CapabilityGrant[] = [];
    for (const [lifetime, grants] of available) {
      if (!Object.hasOwn(access, lifetime)) continue;
      const mode = access[lifetime as K];
      if (mode === undefined) continue;
      if (mode !== "read" && mode !== "write" && mode !== "readwrite")
        throw new TypeError("Unknown storage access mode");
      if (mode !== "write") result.push(...grants.slice(0, -1));
      if (mode !== "read") result.push(grants[grants.length - 1]);
    }
    return result;
  };
}

const bindings: Record<keyof StorageAccess, readonly CapabilityBinding[]> = {
  persistent: [PersistentRead, PersistentWrite],
  temporary: [TemporaryRead, TemporaryWrite],
  collections: [CollectionRead, VersionedScan, CollectionWrite],
};

// Providers can supply legacy tuples. Check their complete membership and
// keep only the handlers, bound to the canonical, immutable contracts.
function snapshot(
  binding: CapabilityBinding,
  supplied: CapabilityGrant,
): CapabilityGrant {
  const expected = Object.values(binding.operations);
  const invalid = () =>
    new TypeError("Invalid storage grant for " + binding.id);
  if (
    supplied?.kind !== "capability" ||
    supplied.id !== binding.id ||
    supplied.scheduleTask !== undefined ||
    !Array.isArray(supplied.operations) ||
    supplied.operations.length !== expected.length
  )
    throw invalid();
  const operations = expected.map(({ contract }) => {
    const op = supplied.operations.find((item) => item?.id === contract.id);
    if (
      op?.kind !== "operation" ||
      op.contract?.id !== contract.id ||
      op.contract.effect !== binding.id ||
      typeof op.handler !== "function"
    )
      throw invalid();
    return Object.freeze(grant.handler(contract, op.handler));
  });
  return Object.freeze({
    kind: "capability",
    id: binding.id,
    operations: Object.freeze(operations),
  });
}

type Access = "read" | "write" | "readwrite";
export type StorageAccess = {
  persistent?: Access;
  temporary?: Access;
  collections?: Access;
};
