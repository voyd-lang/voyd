import {
  attempt,
  keyGrants,
  webKeys,
  type StorageOptions,
  type StorageProvider,
} from "./keys.js";
import {
  applyChange,
  collectionNames,
  fail,
  maxKeyBytes,
  maxValueBytes,
  optional,
  validateChanges,
  validateCollection,
  validateKey,
  validateNamespace,
  type Versioned,
} from "./protocol.js";
import { prepareScan } from "./scan.js";

/** Open lazily so unavailable or denied storage is a recoverable operation
 * error. One object store for all collections allows atomic cross-table writes. */
export function indexedDbStorage({
  namespace,
  collections = [],
}: StorageOptions): StorageProvider {
  validateNamespace(namespace);
  const allowed = collectionNames(collections);
  let connection: Promise<IDBDatabase> | undefined;
  let closed = false;
  function checkOpen() {
    if (closed) fail("Unavailable");
  }
  async function run<T>(
    name: string,
    mode: IDBTransactionMode,
    start: Start<T>,
  ) {
    checkOpen();
    if (!connection) {
      const opening = openDatabase(namespace, () => {
        if (connection === opening) connection = undefined;
      });
      connection = opening;
    }
    const db = await connection;
    checkOpen();
    return transact(db.transaction(name, mode), name, start);
  }

  return {
    persistent: keyGrants("persistent", {
      async get(key) {
        const request = await run("keys", "readonly", (store) =>
          store.get(key),
        );
        return request.result;
      },
      async set(key, value) {
        await run("keys", "readwrite", (store) => store.put(value, key));
      },
      async remove(key) {
        await run("keys", "readwrite", (store) => store.delete(key));
      },
    }),
    temporary: webKeys("temporary", namespace, () => {
      checkOpen();
      return globalThis.sessionStorage;
    }),
    read: {
      get: (collection, key) =>
        attempt(async () => {
          validateCollection(collection, allowed);
          const index = [collection, validateKey(key)];
          const request = await run("rows", "readonly", (store) =>
            store.get(index),
          );
          return optional(
            request.result === undefined ? undefined : record(request.result),
          );
        }),
      scan: (collection, query) =>
        attempt(async () => {
          checkOpen();
          validateCollection(collection, allowed);
          const scan = prepareScan({ namespace, collection, query });
          if (scan.empty) return scan.finish();
          await run("rows", "readonly", (store, read) => {
            // [name] sorts before [name, binary], and an array subkey
            // sorts after every binary key. An empty interval needs no cursor.
            const range = IDBKeyRange.bound(
              scan.lower.length ? [collection, scan.lower] : [collection],
              [collection, scan.upper ?? []],
              scan.lowerOpen,
              true,
            );
            read(
              store.openCursor(range, scan.reverse ? "prev" : "next"),
              (cursor) => {
                if (!cursor) return;
                const key = cursor.key;
                if (
                  !Array.isArray(key) ||
                  key.length !== 2 ||
                  key[0] !== collection ||
                  !(key[1] instanceof ArrayBuffer) ||
                  !key[1].byteLength ||
                  key[1].byteLength > maxKeyBytes
                )
                  fail("Failed");
                if (
                  scan.add(new Uint8Array(key[1]), record(cursor.value).value)
                )
                  cursor.continue();
              },
            );
          });
          return scan.finish();
        }),
    },
    write: {
      commit: (changes) =>
        attempt(async () => {
          validateChanges(changes, allowed);
          // Snapshot all parameters and binary data before awaiting open().
          const batch = changes.map((change) => ({
            key: [change.collection, validateKey(change.key)],
            op: change.$variant,
            expected:
              change.$variant === "CheckRevision" ? { ...change } : undefined,
            row:
              change.$variant === "CheckRevision"
                ? undefined
                : applyChange(change, undefined),
          }));
          await run("rows", "readwrite", (store, read) => {
            // Queue every precondition before any mutation within this
            // transaction. A failed precondition or add aborts the entire batch.
            for (const { key, expected } of batch) {
              if (expected)
                read(store.get(key), (value) => {
                  applyChange(
                    expected,
                    value === undefined ? undefined : record(value),
                  );
                });
            }
            for (const { key, op, row } of batch) {
              if (op === "Insert") store.add(row, key);
              if (op === "Put") store.put(row, key);
              if (op === "Remove") store.delete(key);
            }
          });
          return {};
        }),
    },
    close() {
      closed = true;
      void connection?.then(
        (db) => db.close(),
        () => {},
      );
    },
  };
}

function record(value: Versioned): Versioned {
  if (
    !value ||
    typeof value.revision !== "string" ||
    !/^[0-9a-f]{32}$/.test(value.revision) ||
    !(value.value instanceof Uint8Array)
  )
    fail("Failed");
  if (value.value.byteLength > maxValueBytes) fail("LimitExceeded");
  return { revision: value.revision, value: value.value };
}

function openDatabase(namespace: string, reset: () => void) {
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) fail("Unavailable");
    const request = indexedDB.open("voyd.storage:" + namespace, 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new DOMException("Blocked database", "InvalidStateError"));
    };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }
      request.result.createObjectStore("keys");
      request.result.createObjectStore("rows");
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onversionchange = () => {
        db.close();
        reset();
      };
      db.onclose = reset;
      resolve(db);
    };
  });
  void pending.catch(reset);
  return pending;
}

type Read = <V>(request: IDBRequest<V>, consume: (value: V) => void) => void;
type Start<T> = (store: IDBObjectStore, read: Read) => T;

// IDB transactions are active only during creation and request callbacks.
// Never await between requests. Resolve writes only on transaction completion.
function transact<T>(
  transaction: IDBTransaction,
  name: string,
  start: Start<T>,
) {
  return new Promise<T>((resolve, reject) => {
    let result: T;
    let cause: unknown;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(cause ?? transaction.error);
    const guard = (work: () => void) => {
      try {
        work();
      } catch (error) {
        cause = error;
        transaction.abort();
      }
    };
    const read: Read = (request, consume) => {
      request.onsuccess = () => guard(() => consume(request.result));
    };
    guard(() => {
      result = start(transaction.objectStore(name), read);
    });
  });
}
