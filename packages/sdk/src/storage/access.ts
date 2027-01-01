import type { CapabilityGrant } from "@voyd-lang/js-host";

/** Snapshot the read group(s) and the final write group independently of
 * the legacy tuples a caller can destructure or reorder. */
export function storageGrants<K extends keyof StorageAccess>(
  groups: Record<K, readonly CapabilityGrant[]>,
) {
  const available = new Map<string, readonly CapabilityGrant[]>();
  for (const lifetime of Object.keys(groups) as K[]) {
    available.set(lifetime, [...groups[lifetime]]);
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

type Access = "read" | "write" | "readwrite";
export type StorageAccess = {
  persistent?: Access;
  temporary?: Access;
  collections?: Access;
};
