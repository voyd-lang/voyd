export { memoryStorage } from "./memory.js";
export { indexedDbStorage } from "./indexed-db.js";
export { webPersistentStorage, webTemporaryStorage } from "./keys.js";
export type { StorageProvider, StorageOptions } from "./keys.js";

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
} from "./protocol.js";
