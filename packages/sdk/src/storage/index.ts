export { memoryStorage } from "./memory.js";
export { indexedDbStorage } from "./indexed-db.js";
export { webPersistentStorage, webTemporaryStorage } from "./keys.js";
export type { KeyStore, StorageOptions } from "./keys.js";
export {
  defineStorageProvider,
  storageRegistry,
  type StorageProvider,
  type StorageAdapter,
  type StorageAccess,
  type ProviderOptions,
  type StorageFactory,
} from "./provider.js";

// Shared adapter primitives for host providers such as @voyd-lang/storage-lmdb.
export { prepareScan } from "./scan.js";
export {
  applyChange,
  collectionNames,
  fail,
  failure,
  maxValueBytes,
  ok,
  optional,
  validateChanges,
  validateCollection,
  validateKey,
  validateNamespace,
  validateText,
  type Change,
  type Page,
  type Scan,
  type StoreErrorCode,
  type Versioned,
  type VersionedPage,
} from "./protocol.js";
