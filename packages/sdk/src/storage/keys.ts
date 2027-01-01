import { storageGrants } from "./access.js";
import {
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  grant,
  type CapabilityGrant,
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

/** A lazy localStorage binding. No storage access occurs at import or setup. */
export function webPersistentStorage({ namespace }: WebOptions) {
  const persistent = webKeys(
    "persistent",
    namespace,
    () => globalThis.localStorage,
  );
  return Object.assign(persistent, {
    grants: storageGrants({ persistent }),
    close() {},
  });
}

/** Use a tab's page session. Access from a worker yields Unavailable. */
export function webTemporaryStorage({ namespace }: WebOptions) {
  const temporary = webKeys(
    "temporary",
    namespace,
    () => globalThis.sessionStorage,
  );
  return Object.assign(temporary, {
    grants: storageGrants({ temporary }),
    close() {},
  });
}

type WebOptions = Pick<StorageOptions, "namespace">;
type Lifetime = "persistent" | "temporary";
type MaybePromise<T> = T | Promise<T>;
export type KeyStore = {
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
