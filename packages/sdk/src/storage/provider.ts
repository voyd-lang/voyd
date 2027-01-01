import {
  CollectionRead,
  CollectionWrite,
  VersionedScan,
  grant,
  type CapabilityGrant,
  type CollectionReadHandlers,
  type CollectionWriteHandlers,
  type VersionedScanHandlers,
} from "@voyd-lang/js-host";
import { storageGrants, type StorageAccess } from "./access.js";
export type { StorageAccess } from "./access.js";
import { keyGrants, type KeyStore, type StorageOptions } from "./keys.js";
import { collectionNames, ok, validateNamespace } from "./protocol.js";

/** One adapter implements one snapshot scan. The old page type is a projection
 * of that snapshot, never a second lookup per row. No operations are implicit. */
export function defineStorageProvider<T extends void | Promise<void>>(
  adapter: Omit<StorageAdapter, "close"> & { close(): T },
): Omit<StorageProvider, "close"> & { close(): T } {
  const { persistent, temporary } = adapter;
  const get = adapter.get.bind(adapter);
  const scanVersioned = adapter.scanVersioned.bind(adapter);
  const commit = adapter.commit.bind(adapter);
  const close = adapter.close.bind(adapter);
  const keys = {
    persistent: Array.isArray(persistent)
      ? persistent
      : keyGrants("persistent", persistent),
    temporary: Array.isArray(temporary)
      ? temporary
      : keyGrants("temporary", temporary),
  };
  const read: CollectionReadHandlers = {
    get,
    async scan(collection, query) {
      const page = await scanVersioned(collection, query);
      if (page.$variant === "Err") return page;
      const entries = page.value.entries.map(({ key, value }) => ({
        key,
        value,
      }));
      return ok({ ...page.value, entries });
    },
  };
  const write = { commit };
  const versions = { scanVersioned };
  const collections = [
    grant.capability(CollectionRead, read),
    grant.capability(VersionedScan, versions),
    grant.capability(CollectionWrite, write),
  ];
  return {
    ...keys,
    read,
    write,
    versions,
    close,
    grants: storageGrants({ ...keys, collections }),
  };
}

type KeyGrants = [CapabilityGrant, CapabilityGrant];
export type StorageAdapter = {
  persistent: KeyStore | KeyGrants;
  temporary: KeyStore | KeyGrants;
  get: CollectionReadHandlers["get"];
  scanVersioned: VersionedScanHandlers["scanVersioned"];
  commit: CollectionWriteHandlers["commit"];
  close(): void | Promise<void>;
};

export type StorageProvider = {
  /** Select the lifetime and access mode independently of the backing store. */
  grants(access: StorageAccess): CapabilityGrant[];
  /** Individual handlers and key grants remain available for narrow bindings. */
  persistent: KeyGrants;
  temporary: KeyGrants;
  read: CollectionReadHandlers;
  versions: VersionedScanHandlers;
  write: CollectionWriteHandlers;
  close(): void | Promise<void>;
};

export type ProviderOptions = StorageOptions & {
  collections: readonly string[];
  path?: string;
};
export type StorageFactory = (
  options: ProviderOptions,
) => StorageProvider | Promise<StorageProvider>;

/** Host-owned factory registry. No global state or code discovery on import. */
export function storageRegistry() {
  const factories = new Map<string, StorageFactory>();
  return {
    register(name: string, open: StorageFactory) {
      if (!name || factories.has(name) || typeof open !== "function")
        throw new TypeError("Expected a unique storage provider");
      factories.set(name, open);
    },
    async open({
      provider,
      namespace,
      collections,
      path,
    }: ProviderOptions & { provider: string }) {
      const open = factories.get(provider);
      if (!open) throw new Error("Unknown storage provider");
      validateNamespace(namespace);
      const names = [...collectionNames(collections)];
      return open({ namespace, collections: names, path });
    },
  };
}
