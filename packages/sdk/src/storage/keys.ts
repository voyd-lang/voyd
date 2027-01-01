import {
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  grant,
  type CapabilityGrant,
  type CollectionReadHandlers,
  type CollectionWriteHandlers,
} from "@voyd-lang/js-host";
import {
  fail,
  failure,
  ok,
  optional,
  validateKey,
  validateNamespace,
  validateText,
} from "./protocol.js";

export type StorageOptions = {
  /** Host-controlled partition. */
  namespace: string;
  /** Only these collection names may be accessed. Empty by default. */
  collections?: readonly string[];
};

export type StorageProvider = {
  /** Grant either operation group separately, or spread both into grants. */
  persistent: [CapabilityGrant, CapabilityGrant];
  temporary: [CapabilityGrant, CapabilityGrant];
  read: CollectionReadHandlers;
  write: CollectionWriteHandlers;
  close(): void;
};

/** A lazy localStorage binding. No storage access occurs at import or setup. */
export function webPersistentStorage({ namespace }: WebOptions) {
  return webKeys("persistent", namespace, () => globalThis.localStorage);
}

/** Use a tab's page session. Access from a worker yields Unavailable. */
export function webTemporaryStorage({ namespace }: WebOptions) {
  return webKeys("temporary", namespace, () => globalThis.sessionStorage);
}

type WebOptions = Pick<StorageOptions, "namespace">;
type Lifetime = "persistent" | "temporary";
type MaybePromise<T> = T | Promise<T>;
type KeyStore = {
  get(key: string): MaybePromise<string | undefined>;
  set(key: string, value: string): MaybePromise<void>;
  remove(key: string): MaybePromise<void>;
};

export function webKeys(
  lifetime: Lifetime,
  namespace: string,
  open: () => Storage,
) {
  validateNamespace(namespace);
  const storage = () => open() ?? fail("Unavailable");
  const name = (key: string) =>
    JSON.stringify(["voyd", lifetime, namespace, key]);
  return keyGrants(lifetime, {
    get: (key) => storage().getItem(name(key)) ?? undefined,
    set: (key, value) => storage().setItem(name(key), value),
    remove: (key) => storage().removeItem(name(key)),
  });
}

export function keyGrants(
  lifetime: Lifetime,
  store: KeyStore,
): [CapabilityGrant, CapabilityGrant] {
  const read = lifetime === "persistent" ? PersistentRead : TemporaryRead;
  const write = lifetime === "persistent" ? PersistentWrite : TemporaryWrite;
  return [
    grant.capability(read, {
      get: (key) =>
        attempt(async () => {
          validateKey(key);
          const value = await store.get(key);
          if (value !== undefined) validateText(value);
          return optional(value);
        }),
    }),
    grant.capability(write, {
      set: (key, value) =>
        attempt(async () => {
          validateKey(key);
          validateText(value);
          await store.set(key, value);
          return {};
        }),
      remove: (key) =>
        attempt(async () => {
          validateKey(key);
          await store.remove(key);
          return {};
        }),
    }),
  ];
}

export async function attempt<T>(action: () => MaybePromise<T>) {
  try {
    return ok(await action());
  } catch (error) {
    return failure(error);
  }
}
