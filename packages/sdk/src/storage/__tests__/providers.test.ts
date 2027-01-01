import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  CollectionRead,
  CollectionWrite,
  createSdk,
  grant,
  type CompileSuccessResult,
} from "@voyd-lang/sdk/browser";
import {
  defineStorageProvider,
  indexedDbStorage,
  maxValueBytes,
  memoryStorage,
  storageRegistry,
  webPersistentStorage,
  webTemporaryStorage,
  type Change,
  type Scan,
  type StorageAdapter,
  type StorageProvider,
} from "@voyd-lang/sdk/storage";

const namespace = "social";
const options = { namespace, collections: ["users", "posts", "__proto__"] };
const scan = { limit: 50, reverse: false };
const write = (key: string, value: number, collection = "posts") =>
  ({ $variant: "Put", collection, key, value: Uint8Array.of(value) }) as const;
const err = (kind: string) => ({ $variant: "Err", error: { $variant: kind } });
const ok = <T>(value: T) => ({ $variant: "Ok", value });
const none = ok({ $variant: "None" });
const some = <T>(value: T) => ok({ $variant: "Some", value });

let program: CompileSuccessResult;
beforeAll(async () => {
  const result = await createSdk().compile({
    source: `
use std::storage
use std::storage::StorageError

pub fn save(k: String, value: String): storage::PersistentWrite -> Result<Unit, StorageError>
  storage::persistent<String>(k).set(value)

pub fn load(k: String): storage::PersistentRead -> Result<Optional<String>, StorageError>
  storage::persistent<String>(k).get()

pub fn clear(k: String): storage::PersistentWrite -> Result<Unit, StorageError>
  storage::persistent<String>(k).remove()

pub fn draft(k: String, value: String): storage::TemporaryWrite -> Result<Unit, StorageError>
  storage::temporary<String>(k).set(value)

pub fn restore(k: String): storage::TemporaryRead -> Result<Optional<String>, StorageError>
  storage::temporary<String>(k).get()

pub type Post = { id: i64, text: String }
pub fn first(): (storage::CollectionRead, storage::CollectionWrite) -> Result<Post, StorageError>
  let posts = storage::collection<Post>("posts")
  posts.set("01", { id: 9007199254740993i64, text: "Hi" })?
  let page = posts.scan(limit: 1)?
  Ok { value: page.entries.at(0).value }

`,
  });
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  program = result;
});

beforeEach(() => {
  const keys = new Map<string, string>();
  const storage = {
    getItem: (name: string) => keys.get(name) ?? null,
    setItem: (name: string, text: string) => keys.set(name, text),
    removeItem: (name: string) => keys.delete(name),
  };
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const invoke = (
  grants: StorageProvider["persistent"],
  entryName: string,
  ...args: string[]
) => program.run({ entryName, grants, args });

for (const factory of [memoryStorage, indexedDbStorage]) {
  describe(factory.name, () => {
    let db: StorageProvider;
    beforeEach(() => {
      db = factory(options);
    });
    afterEach(() => {
      db.close();
    });

    it("uses separate lifetime grants and round trips a typed MessagePack page", async () => {
      const key = "draft/🐇";
      expect(await invoke(db.persistent, "load", key)).toEqual(none);
      expect(await invoke(db.persistent, "save", key, "")).toEqual(ok({}));
      expect(await invoke(db.temporary, "draft", key, "draft")).toEqual(ok({}));
      expect(await invoke(db.persistent, "load", key)).toEqual(some(""));
      expect(await invoke(db.temporary, "restore", key)).toEqual(some("draft"));
      expect(await invoke(db.persistent, "clear", key)).toEqual(ok({}));
      expect(await invoke(db.persistent, "load", key)).toEqual(none);
      expect(
        await program.run({
          entryName: "first",
          grants: [
            grant.capability(CollectionRead, db.read),
            grant.capability(CollectionWrite, db.write),
          ],
        }),
      ).toEqual(ok({ id: 9007199254740993n, text: "Hi" }));
    });

    it("grants versioned pages independently of writes", async () => {
      expect(db.grants({})).toEqual([]);
      expect(db.grants({ temporary: "write" })).toEqual([db.temporary[1]]);
      expect(
        db
          .grants({ collections: "read" })
          .flatMap((g) => g.operations)
          .map((op) => op.id),
      ).toEqual([
        "voyd.std.storage.collection.get",
        "voyd.std.storage.collection.scan",
        "voyd.std.storage.collection.scan_versioned",
      ]);
      await db.write.commit([write("a", 1)]);
      const initial = await db.read.get("posts", "a");
      if (initial.$variant !== "Ok" || initial.value.$variant !== "Some")
        throw Error("Missing row");
      expect(await db.versions.scanVersioned("posts", scan)).toEqual(
        ok({ entries: [{ key: "a", ...initial.value.value }] }),
      );
    });

    it("rejects forbidden collections, oversized requests and invalid keys before mutation", async () => {
      expect(
        await db.write.commit([write("01", 1), write("02", 2, "constructor")]),
      ).toEqual(err("Denied"));
      expect(await db.read.get("posts", "01")).toEqual(none);
      expect(await db.read.scan("constructor", scan)).toEqual(err("Denied"));
      expect(await db.write.commit([write("", 1)])).toEqual(err("InvalidKey"));
      expect(await db.read.get("posts", "🐇".repeat(97))).toEqual(
        err("InvalidKey"),
      );
      expect(await db.write.commit(Array(1001).fill(write("01", 1)))).toEqual(
        err("LimitExceeded"),
      );
      expect(await db.read.scan("posts", { ...scan, limit: 1001 })).toEqual(
        err("InvalidRange"),
      );
      expect(
        await db.read.scan("posts", { ...scan, start: "z", end: "a" }),
      ).toEqual(err("InvalidRange"));
      expect(await db.write.commit([write("x\0y", 5, "__proto__")])).toEqual(
        ok({}),
      );
      db.close();
      expect(await db.read.get("posts", "01")).toEqual(err("Unavailable"));
    });

    it("rolls back all collections if a unique insert loses a race", async () => {
      const create = (id: string) =>
        db.write.commit([
          write(id, 1, "users"),
          { ...write("unique", 1), $variant: "Insert" },
        ]);
      const replies = await Promise.all([create("a"), create("b")]);
      expect(replies).toEqual(
        expect.arrayContaining([ok({}), err("Conflict")]),
      );
      const page = await db.read.scan("users", scan);
      expect(page.$variant === "Ok" && page.value.entries.length).toBe(1);
    });

    it("caps value and batch bytes before writes and resumes a full page", async () => {
      const oversized = new Uint8Array(maxValueBytes + 1);
      const row = {
        ...write("a", 1),
        value: oversized.subarray(0, maxValueBytes),
      };
      const last = write("b", 2);
      expect(await db.write.commit([{ ...row, value: oversized }])).toEqual(
        err("LimitExceeded"),
      );
      expect(await db.write.commit([row, row, last])).toEqual(
        err("LimitExceeded"),
      );
      expect(await db.read.get("posts", "a")).toEqual(none);
      expect(await db.write.commit([row, last])).toEqual(ok({}));
      const page = await db.read.scan("posts", scan);
      if (page.$variant !== "Ok") throw Error("Missing page");
      expect(page.value.entries.map(({ key }) => key)).toEqual(["a"]);
      expect(page.value.next).toBeTruthy();
      expect(
        await db.read.scan("posts", { ...scan, after: page.value.next }),
      ).toEqual(ok({ entries: [{ key: "b", value: last.value }] }));
    });

    it("compares revisions against the initial snapshot and owns all values", async () => {
      const row = write("A", 1);
      const put = db.write.commit([row]);
      row.value[0] = 2;
      expect(await put).toEqual(ok({}));
      const initial = await db.read.get("posts", "A");
      if (initial.$variant !== "Ok" || initial.value.$variant !== "Some")
        throw Error("Missing record");
      const { value, revision } = initial.value.value;
      expect(value[0]).toBe(1);
      value[0] = 9;
      expect(await db.read.get("posts", "A")).toEqual(
        some({ value: Uint8Array.of(1), revision }),
      );
      const check: Change = {
        $variant: "CheckRevision",
        collection: "posts",
        key: "A",
        revision,
      };
      const remove: Change = {
        $variant: "Remove",
        collection: "posts",
        key: "A",
      };
      expect(
        await db.write.commit([
          remove,
          { ...write("A", 1), $variant: "Insert" },
          check,
        ]),
      ).toEqual(ok({}));
      expect(await db.write.commit([write("B", 2), check])).toEqual(
        err("Conflict"),
      );
      expect(await db.read.get("posts", "B")).toEqual(none);
    });

    it("intersects binary prefix/range and paginates exclusively across fresh snapshots", async () => {
      const expected = ["a", "b", "\uE000", "\uFEFF", "🐇"].map(
        (s) => "p/" + s,
      );
      const rows = ["p", ...expected, "q", "\uFEFF"];
      await db.write.commit([
        ...rows.map((key, i) => write(key, i)),
        write("p/x", 9, "users"),
      ]);
      const page = async (query: Scan) => {
        const result = await db.read.scan("posts", query);
        if (result.$variant !== "Ok") throw Error(JSON.stringify(result));
        return {
          keys: result.value.entries.map((entry) => entry.key),
          next: result.value.next,
        };
      };
      expect((await page(scan)).keys).toEqual(rows);
      expect(
        (await page({ ...scan, prefix: "p/", start: "p/b", end: "p/🐇" })).keys,
      ).toEqual(expected.slice(1, -1));
      expect((await page({ ...scan, prefix: "p/", end: "p/" })).keys).toEqual(
        [],
      );
      const query = { prefix: "p/", reverse: true, limit: 2 };
      const { keys, next } = await page(query);
      expect(keys).toEqual(expected.slice(-2).reverse());
      expect(next).toBeTruthy();
      const rest = { ...query, after: next, limit: 50 };
      expect(await db.read.scan("posts", { ...rest, reverse: false })).toEqual(
        err("InvalidCursor"),
      );
      expect(await db.read.scan("posts", { ...rest, prefix: "p" })).toEqual(
        err("InvalidCursor"),
      );
      expect(await db.read.scan("users", rest)).toEqual(err("InvalidCursor"));
      const other = factory({ ...options, namespace: "other" });
      expect(await other.read.scan("posts", rest)).toEqual(
        err("InvalidCursor"),
      );
      other.close();
      expect(
        await db.read.scan("posts", { ...rest, after: "invalid" }),
      ).toEqual(err("InvalidCursor"));
      await db.write.commit([write("p/c", 77)]);
      expect(await page(rest)).toEqual({
        keys: ["p/\uE000", "p/c", "p/b", "p/a"],
        next: undefined,
      });
      const first = await page({ ...scan, limit: 1 });
      expect((await page({ ...scan, after: first.next })).keys).toEqual([
        "p/a",
        "p/b",
        "p/c",
        ...rows.slice(3),
      ]);
    });
  });
}

it("validates storage grant tuples before selecting a lifetime and access mode", async () => {
  const base = memoryStorage(options);
  const [read, write] = base.persistent;
  const provider = (persistent: StorageAdapter["persistent"]) =>
    defineStorageProvider({
      persistent,
      temporary: base.temporary,
      get: base.read.get,
      scanVersioned: base.versions.scanVersioned,
      commit: base.write.commit,
      close: base.close,
    });
  for (const bad of [
    [write, read],
    base.temporary,
    [read, base.temporary[1]],
    [read],
    [read, write, write],
    [{ ...read, kind: "operation" }, write],
    [{ ...read, operations: [write.operations[0]] }, write],
    [
      read,
      { ...write, operations: [write.operations[0], write.operations[0]] },
    ],
  ])
    expect(() => provider(bad as never)).toThrow(/storage grant/i);

  const mutable = { ...read, operations: [...read.operations] };
  const tuple: StorageProvider["persistent"] = [mutable, write];
  const db = provider(tuple);
  tuple.reverse();
  Object.assign(mutable, write);
  const grants = db.grants({ persistent: "read" });
  expect(grants).toEqual([read]);
  expect(
    await program.run({ entryName: "load", grants, args: ["key"] }),
  ).toEqual(none);
  await expect(
    program.run({ entryName: "save", grants, args: ["key", "value"] }),
  ).rejects.toThrow(/No handler/);
  await db.close();
});

it("keeps each provider method bound to its stateful adapter", async () => {
  class Provider implements StorageAdapter {
    #db = memoryStorage(options);
    persistent = this.#db.persistent;
    temporary = this.#db.temporary;
    get(collection: string, key: string) {
      return this.#db.read.get(collection, key);
    }
    scanVersioned(collection: string, query: Scan) {
      return this.#db.versions.scanVersioned(collection, query);
    }
    commit(changes: readonly Change[]) {
      return this.#db.write.commit(changes);
    }
    close() {
      this.#db.close();
    }
  }
  const db = defineStorageProvider(new Provider());
  const { commit } = db.write;
  const { get, scan: page } = db.read;
  const { scanVersioned } = db.versions;
  const { close } = db;
  expect(await commit([write("one", 7)])).toEqual(ok({}));
  const row = await get("posts", "one");
  if (row.$variant !== "Ok" || row.value.$variant !== "Some")
    throw Error("row");
  const entry = { key: "one", value: Uint8Array.of(7) };
  expect(await page("posts", scan)).toEqual(ok({ entries: [entry] }));
  expect(await scanVersioned("posts", scan)).toEqual(
    ok({
      entries: [{ ...entry, revision: row.value.value.revision }],
    }),
  );
  close();
  expect(await get("posts", "one")).toEqual(err("Unavailable"));
});

it("limits factory selection to the host registry and snapshots allowed names", async () => {
  const registry = storageRegistry();
  const names = ["posts"];
  const config = { provider: "local", namespace, collections: names };
  await expect(registry.open(config)).rejects.toThrow(/Unknown storage/);
  registry.register("local", memoryStorage);
  expect(() => registry.register("local", indexedDbStorage)).toThrow(/unique/);
  await expect(
    registry.open({ ...config, collections: ["posts", "posts"] }),
  ).rejects.toThrow(/distinct/);
  const db = await registry.open(config);
  names.push("users");
  expect(await db.versions.scanVersioned("users", scan)).toEqual(err("Denied"));
  await db.close();
});

it("selects narrow Web Storage grants and isolates the legacy tuple", () => {
  const local = webPersistentStorage({ namespace });
  const tab = webTemporaryStorage({ namespace });
  const [read, write] = local;
  expect(local.grants({ persistent: "read" })).toEqual([read]);
  expect(local.grants({ persistent: "write" })).toEqual([write]);
  expect(tab.grants({ temporary: "readwrite" })).toEqual([...tab]);
  expect(tab.grants({})).toEqual([]);
  local.reverse();
  expect(local.grants({ persistent: "read" })).toEqual([read]);
  expect(() => local.grants({ temporary: "write" } as never)).toThrow(
    /lifetime/,
  );
  expect(() => tab.grants(Object.create({ temporary: "write" }))).toThrow(
    /lifetime/,
  );
  local.close();
  tab.close();
});

it("retries an unavailable IndexedDB connection without substituting memory", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const db = indexedDbStorage(options);
  expect(await db.write.commit([write("x", 1)])).toEqual(err("Unavailable"));
  vi.stubGlobal("indexedDB", new IDBFactory());
  expect(await db.read.get("posts", "x")).toEqual(none);
  db.close();
});

it("reopens indexed data and isolates both keys and records by namespace", async () => {
  const first = indexedDbStorage(options);
  await invoke(first.persistent, "save", "draft", "persistent");
  await first.write.commit([write("x", 1)]);
  first.close();
  const next = indexedDbStorage(options);
  const other = indexedDbStorage({ ...options, namespace: "social\0account" });
  expect(await invoke(next.persistent, "load", "draft")).toEqual(
    some("persistent"),
  );
  expect(await invoke(other.persistent, "load", "draft")).toEqual(none);
  expect(await next.read.get("posts", "x")).toMatchObject({
    value: { $variant: "Some" },
  });
  expect(await other.read.get("posts", "x")).toEqual(none);
  next.close();
  other.close();
});

it("isolates Web Storage names and converts denied or full stores to typed failures", async () => {
  const permanent = webPersistentStorage({ namespace });
  const temporary = webTemporaryStorage({ namespace });
  await invoke(permanent, "save", "x:y", "hi");
  await invoke(temporary, "draft", "x:y", "world");
  const other = webPersistentStorage({ namespace: namespace + ":x" });
  expect(await invoke(permanent, "load", "x:y")).toEqual(some("hi"));
  expect(await invoke(other, "load", "y")).toEqual(none);
  expect(await invoke(temporary, "restore", "x:y")).toEqual(some("world"));
  vi.stubGlobal("sessionStorage", {
    setItem() {
      throw new DOMException("Private", "QuotaExceededError");
    },
  });
  expect(await invoke(temporary, "draft", "x", "bad")).toEqual(
    err("QuotaExceeded"),
  );
  vi.stubGlobal("localStorage", {
    getItem() {
      throw new DOMException("Private", "SecurityError");
    },
  });
  expect(await invoke(permanent, "load", "x")).toEqual(err("Denied"));
  vi.stubGlobal("sessionStorage", undefined);
  expect(await invoke(temporary, "restore", "x")).toEqual(err("Unavailable"));
});
