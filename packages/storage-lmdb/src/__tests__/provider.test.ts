import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open as openLmdb } from "lmdb";
import { expect, it, onTestFinished } from "vitest";
import { openLmdbCollections, type LmdbStorage } from "../index.js";

it("rejects an incompatible data file without replacing it", async () => {
  const path = await directory();
  const file = join(path, "data.mdb");
  const foreign = Buffer.alloc(8192, 42);
  await writeFile(file, foreign);
  await expect(openLmdbCollections({ path, collections: [] })).rejects.toThrow(
    /Incompatible LMDB/,
  );
  expect(await readFile(file)).toEqual(foreign);
});

it("refuses to create storage alongside an unrelated named database", async () => {
  const path = await directory();
  const privateDb = openLmdb({ path, name: "private", overlappingSync: false });
  await privateDb.close();
  await expect(openLmdbCollections({ path, collections: [] })).rejects.toThrow(
    /dedicated storage directory/,
  );
  const root = openLmdb({
    path,
    keyEncoding: "binary",
    overlappingSync: false,
  });
  try {
    expect(root.getKeysCount()).toBe(1);
  } finally {
    await root.close();
  }
});

it("commits in IPC order, drains on close and reopens in the requested namespace", async () => {
  const open = await environment();
  const db = await open("notes");
  const bytes = Uint8Array.of(0, 255, 1);
  const write = db.write.commit([put("p", bytes)]);
  bytes.fill(1);
  const lookup = db.read.get("posts", "p");
  const closing = db.close();
  await expect(write).resolves.toEqual(ok({}));
  const result = await lookup;
  expect(result).toMatchObject(
    ok({ $variant: "Some", value: { value: Uint8Array.of(0, 255, 1) } }),
  );
  await closing;
  expect(await db.read.get("posts", "p")).toEqual(err("Unavailable"));

  const other = await open("notes\0");
  expect(await other.read.get("posts", "p")).toEqual(missing);
  await other.close();
  const reopened = await open("notes");
  expect(await reopened.read.get("posts", "p")).toEqual(result);
});

it("rolls back a uniqueness conflict in a second collection and checks the original revision", async () => {
  const db = await (await environment())();
  const handle = {
    ...put("alice"),
    collection: "handles",
    $variant: "Insert",
  } as const;
  const results = await Promise.all([
    db.write.commit([put("a"), handle]),
    db.write.commit([put("b"), handle]),
  ]);
  expect(results).toEqual([ok({}), err("Conflict")]);
  expect(await db.read.get("posts", "b")).toEqual(missing);
  const original = await db.read.get("posts", "a");
  if (original.$variant !== "Ok" || original.value.$variant !== "Some")
    throw new Error("Expected the committed row");
  const page = await db.versions.scanVersioned("posts", {
    limit: 1,
    reverse: false,
  });
  expect(page).toEqual(
    ok({ entries: [{ key: "a", ...original.value.value }] }),
  );
  const check = {
    $variant: "CheckRevision",
    collection: "posts",
    key: "a",
    revision: original.value.value.revision,
  } as const;
  expect(await db.write.commit([put("a"), check])).toEqual(ok({}));
  expect(await db.write.commit([check, put("b")])).toEqual(err("Conflict"));
  expect(await db.read.get("posts", "b")).toEqual(missing);
  expect(
    await db.write.commit([put("c"), { ...put("x"), collection: "auth" }]),
  ).toEqual(err("Denied"));
  expect(await db.read.get("posts", "c")).toEqual(missing);
});

it("serializes competing inserts from independent workers in the same environment", async () => {
  const open = await environment();
  const left = await open();
  const right = await open();
  const insert = (value: number) =>
    ({ ...put("shared", Uint8Array.of(value)), $variant: "Insert" }) as const;
  const results = await Promise.all([
    left.write.commit([insert(1)]),
    right.write.commit([insert(2)]),
  ]);
  expect(results).toEqual(expect.arrayContaining([ok({}), err("Conflict")]));
  const saved = await left.read.get("posts", "shared");
  expect(saved).toMatchObject(
    ok({
      $variant: "Some",
      value: {
        value: Uint8Array.of(results[0].$variant === "Ok" ? 1 : 2),
      },
    }),
  );
  expect(await right.read.get("posts", "shared")).toEqual(saved);
});

it("bounds forward and reverse cursors to the collection and resumes after a deleted pivot", async () => {
  const db = await (await environment())();
  const keys = ["a", "a\0", "a\ue000", "a😀", "b"];
  expect(
    await db.write.commit([
      ...keys.map((key) => put(key)),
      { ...put("x"), collection: "handles" },
      { ...put("x"), collection: "posts\0" },
    ]),
  ).toEqual(ok({}));
  const range = {
    limit: 2,
    reverse: true,
    prefix: "a",
    start: "a\0",
    end: "b",
  };
  const first = await db.read.scan("posts", range);
  if (first.$variant !== "Ok" || !first.value.next)
    throw new Error("Expected a partial page");
  expect(first.value.entries.map(({ key }) => key)).toEqual(["a😀", "a\ue000"]);
  const after = first.value.next;
  await db.write.commit([
    { $variant: "Remove", collection: "posts", key: "a\ue000" },
  ]);
  expect(await db.read.scan("posts", { ...range, after })).toEqual(
    ok({ entries: [{ key: "a\0", value: Uint8Array.of(42) }] }),
  );
  expect(await db.read.scan("handles", { ...range, after })).toEqual(
    err("InvalidCursor"),
  );
  const all = await db.read.scan("posts", { limit: 100, reverse: false });
  expect(all).toEqual(
    ok({
      entries: ["a", "a\0", "a😀", "b"].map((key) => ({
        key,
        value: Uint8Array.of(42),
      })),
    }),
  );
});

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "voyd-storage-"));
  onTestFinished(() => rm(path, { recursive: true }));
  return path;
}

async function environment() {
  const path = await directory();
  const opened: LmdbStorage[] = [];
  onTestFinished(async () => {
    await Promise.all(opened.map((db) => db.close()));
  });
  return async (namespace = "social") => {
    const db = await openLmdbCollections({
      path,
      namespace,
      collections: ["posts", "handles", "posts\0"],
    });
    opened.push(db);
    return db;
  };
}

const put = (key: string, value = Uint8Array.of(42)) =>
  ({ $variant: "Put", collection: "posts", key, value }) as const;
const ok = (value: unknown) => ({ $variant: "Ok", value });
const err = (code: string) => ({ $variant: "Err", error: { $variant: code } });
const missing = ok({ $variant: "None" });
