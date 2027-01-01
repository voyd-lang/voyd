import type {
  PersistentReadHandlers,
  PersistentWriteHandlers,
} from "@voyd-lang/sdk/grants";
import type { StorageProvider } from "@voyd-lang/sdk/storage";

export type LmdbOptions = {
  /** Host-owned local directory containing the LMDB environment. */
  path: string;
  /** Defaults to "default". */
  namespace?: string;
  /** Pass [] to allow only key storage. */
  collections: readonly string[];
};

export type LmdbStorage = Omit<StorageProvider, "close"> & {
  close(): Promise<void>;
};

export type Handlers = Pick<StorageProvider["read"], "get"> &
  StorageProvider["versions"] &
  StorageProvider["write"] & {
    persistentGet: PersistentReadHandlers["get"];
    persistentSet: PersistentWriteHandlers["set"];
    persistentRemove: PersistentWriteHandlers["remove"];
  };

export type Command = {
  [K in keyof Handlers]: { operation: K; args: Parameters<Handlers[K]> };
}[keyof Handlers];
