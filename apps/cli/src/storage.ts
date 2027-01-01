import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import {
  CollectionRead,
  CollectionWrite,
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  grant,
  type CapabilityGrant,
} from "@voyd-lang/sdk/grants";
import { parseFile } from "./policy.js";

/** One provider per invocation. Only explicitly selected operations reach
 * the program, its HTTP handlers or a delegated package operation. */
export async function openStorage(file?: string, authPath?: string) {
  if (!file) throw new Error("Storage grants require --storage <file>");
  const config = parseStorage(file, parseFile(await readFile(file)));
  if (
    authPath &&
    config.provider === "lmdb" &&
    (await directory(config.path)) === (await directory(authPath))
  )
    throw new Error(
      "Use separate directories for authentication and application storage",
    );
  const db =
    config.provider === "lmdb"
      ? await (
          await import("@voyd-lang/storage-lmdb")
        ).openLmdbCollections(config)
      : (await import("@voyd-lang/sdk/storage")).memoryStorage(config);
  return {
    grants: [
      ...db.persistent,
      ...db.temporary,
      grant.capability(CollectionRead, db.read),
      grant.capability(CollectionWrite, db.write),
    ],
    close: () => db.close(),
  };
}

async function directory(path: string) {
  // Resolve parent symlinks even before the database has been created.
  const missing: string[] = [];
  for (;;) {
    try {
      return resolve(await realpath(path), ...missing.reverse());
    } catch (error) {
      const parent = dirname(path);
      if (parent === path || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
      missing.push(basename(path));
      path = parent;
    }
  }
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
    grant.capability(CollectionWrite, { commit: unavailable }),
  ];
}

function parseStorage(file: string, value: unknown) {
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
  if (provider === "memory" && path === undefined)
    return { provider, namespace, collections } as const;
  if (
    provider === "lmdb" &&
    typeof path === "string" &&
    path &&
    path.isWellFormed()
  )
    return {
      provider,
      namespace,
      collections,
      path: resolve(dirname(file), path),
    } as const;
  throw new Error(
    "Use provider 'memory' without a path or 'lmdb' with a database path",
  );
}
