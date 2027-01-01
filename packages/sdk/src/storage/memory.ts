import {
  attempt,
  keyGrants,
  type StorageOptions,
  type StorageProvider,
} from "./keys.js";
import {
  applyChange,
  collectionNames,
  fail,
  optional,
  validateChanges,
  validateCollection,
  validateKey,
  validateNamespace,
  type Versioned,
} from "./protocol.js";
import { compareBytes, prepareScan } from "./scan.js";

/** Each call creates private memory. Reuse a provider across runs to keep its state. */
export function memoryStorage({
  namespace = "default",
  collections = [],
}: Partial<StorageOptions> = {}): StorageProvider {
  validateNamespace(namespace);
  const allowed = collectionNames(collections);
  const rows = new Map(
    Array.from(allowed, (name) => [name, new Map<string, Versioned>()]),
  );
  const persistent = new Map<string, string>();
  const temporary = new Map<string, string>();
  let closed = false;
  function checkOpen() {
    if (closed) fail("Unavailable");
  }
  const keys = (map: Map<string, string>) => ({
    get(key: string) {
      checkOpen();
      return map.get(key);
    },
    set(key: string, value: string) {
      checkOpen();
      map.set(key, value);
    },
    remove(key: string) {
      checkOpen();
      map.delete(key);
    },
  });

  return {
    persistent: keyGrants("persistent", keys(persistent)),
    temporary: keyGrants("temporary", keys(temporary)),
    read: {
      get: (collection, key) =>
        attempt(() => {
          checkOpen();
          validateCollection(collection, allowed);
          validateKey(key);
          const row = rows.get(collection)!.get(key);
          return optional(
            row && { revision: row.revision, value: row.value.slice() },
          );
        }),
      scan: (collection, query) =>
        attempt(() => {
          checkOpen();
          validateCollection(collection, allowed);
          const scan = prepareScan({ namespace, collection, query });
          if (scan.empty) return scan.finish();
          const sorted = [];
          for (const [key, row] of rows.get(collection)!) {
            const bytes = validateKey(key);
            const lower = compareBytes(bytes, scan.lower);
            if (lower < 0 || (lower === 0 && scan.lowerOpen)) continue;
            if (scan.upper && compareBytes(bytes, scan.upper) >= 0) continue;
            sorted.push({ bytes, value: row.value });
          }
          sorted.sort((a, b) => compareBytes(a.bytes, b.bytes));
          if (scan.reverse) sorted.reverse();
          for (const { bytes, value } of sorted)
            if (!scan.add(bytes, value)) break;
          return scan.finish();
        }),
    },
    write: {
      commit: (changes) =>
        attempt(() => {
          checkOpen();
          validateChanges(changes, allowed);
          // Stage only touched rows. CheckRevision always sees the original
          // snapshot, while Insert sees any earlier writes in the batch.
          const staged = new Map<string, Map<string, Versioned | undefined>>();
          for (const change of changes) {
            const { collection, key } = change;
            const initial = rows.get(collection)!.get(key);
            if (change.$variant === "CheckRevision") {
              applyChange(change, initial);
              continue;
            }
            let pending = staged.get(collection);
            if (!pending) {
              pending = new Map();
              staged.set(collection, pending);
            }
            pending.set(
              key,
              applyChange(
                change,
                pending.has(key) ? pending.get(key) : initial,
              ),
            );
          }
          for (const [collection, writes] of staged) {
            const target = rows.get(collection)!;
            for (const [key, value] of writes) {
              if (value) target.set(key, value);
              else target.delete(key);
            }
          }
          return {};
        }),
    },
    close() {
      closed = true;
      persistent.clear();
      temporary.clear();
      rows.clear();
    },
  };
}
