import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  CollectionRead,
  VersionedScan,
  CollectionWrite,
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  grant,
  type CapabilityGrant,
} from "@voyd-lang/sdk/grants";
import { findStorageAdapter } from "@voyd-lang/sdk";
import { memoryStorage, storageRegistry } from "@voyd-lang/sdk/storage";
import { parseFile } from "./policy.js";

/** One provider per invocation. Only explicitly selected operations reach
 * the program, its HTTP handlers or a delegated package operation. */
export async function openStorage(file?: string) {
  if (!file) throw new Error("Storage grants require --storage <file>");
  const config = await storageConfig(file);
  const registry = storageRegistry();
  registry.register("memory", memoryStorage);
  registry.register("lmdb", async ({ path, ...options }) => {
    const { openLmdbCollections } = await import("@voyd-lang/storage-lmdb");
    return openLmdbCollections({ ...options, path: path! });
  });
  if (config.provider.startsWith("package:")) {
    const descriptor = await findStorageAdapter(
      config.provider.slice(8),
      dirname(resolve(file)),
    );
    registry.register(config.provider, await descriptor.node());
  }
  const db = await registry.open(config);
  return {
    grants: db.grants({
      persistent: "readwrite",
      temporary: "readwrite",
      collections: "readwrite",
    }),
    close: () => db.close(),
  };
}

/** Keep inspect and adapter planning independent of provider code and data. */
export function inspectStorage(): CapabilityGrant[] {
  function unavailable(): never {
    throw new Error("Storage inspection cannot run an operation");
  }
  const read = { get: unavailable };
  const write = { set: unavailable, remove: unavailable };
  return [
    grant.capability(PersistentRead, read),
    grant.capability(PersistentWrite, write),
    grant.capability(TemporaryRead, read),
    grant.capability(TemporaryWrite, write),
    grant.capability(CollectionRead, { get: unavailable, scan: unavailable }),
    grant.capability(VersionedScan, { scanVersioned: unavailable }),
    grant.capability(CollectionWrite, { commit: unavailable }),
  ];
}

export async function storageConfig(file: string) {
  const value = parseFile(await readFile(file));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a storage configuration object");
  const { provider, namespace, collections, path } = value as Record<
    string,
    unknown
  >;
  for (const key of Object.keys(value))
    if (!["provider", "namespace", "collections", "path"].includes(key))
      throw new Error("Unknown storage field " + key);
  if (typeof namespace !== "string" || !namespace || !namespace.isWellFormed())
    throw new Error("Expected a storage namespace");
  if (
    !Array.isArray(collections) ||
    !collections.every(
      (c): c is string => typeof c === "string" && !!c && c.isWellFormed(),
    ) ||
    new Set(collections).size !== collections.length
  )
    throw new Error("Expected a list of distinct storage collections");
  const validPath =
    typeof path === "string" &&
    path &&
    path.isWellFormed() &&
    !path.includes("\0");
  if (
    typeof provider === "string" &&
    ((provider === "memory" && path === undefined) ||
      (provider === "lmdb" && validPath) ||
      (provider.startsWith("package:") && (path === undefined || validPath)))
  )
    return {
      provider,
      namespace,
      collections,
      path: typeof path === "string" ? resolve(dirname(file), path) : undefined,
    };
  throw new Error(
    "Use provider 'memory' without a path or 'lmdb' with a database path, or package:<name>",
  );
}
