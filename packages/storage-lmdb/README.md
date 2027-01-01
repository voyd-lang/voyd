# @voyd-lang/storage-lmdb

Use LMDB for `std::storage` in a Node host. Open one provider for the
application, share it across requests and await `close()` at shutdown.
The host chooses the directory, namespace and collection allowlist. The
guest needs no filesystem grant.

```ts
import { createSdk } from "@voyd-lang/sdk";
import { CollectionRead, CollectionWrite, grant } from "@voyd-lang/sdk/grants";
import { openLmdbCollections } from "@voyd-lang/storage-lmdb";

const db = await openLmdbCollections({
  path: "./data/node-social",
  namespace: "social",
  collections: ["profiles", "handles", "posts"],
});

try {
  const grants = [
    grant.capability(CollectionRead, db.read),
    grant.capability(CollectionWrite, db.write),
    ...db.persistent,
  ];
  await createSdk().run({ wasm, entryName: "main", grants });
} finally {
  await db.close();
}
```

Here `wasm` is the compiled application's byte array. Omit the write grant
for read-only collections. Pass `collections: []` for key storage alone.
`namespace` defaults to `"default"`. Each namespace partitions both durable
key storage and collections.

- `db.persistent` contains independent read and write grants for durable
  text values. Voyd encodes typed keys as JSON.
- `db.temporary` has the same grant layout and lives in memory until close.
  Requests sharing a provider also share its temporary keys. Keep credentials,
  session tokens and the private auth database separate from application data.
- `db.read` and `db.write` operate on opaque bytes. Scans seek directly to
  the requested range in UTF-8 byte order, forward or backward. Each page
  has its own snapshot. A commit checks all revisions against the initial
  snapshot, then applies changes in order in one write transaction. An
  insert conflict rolls back the entire batch.

The provider uses a worker thread for database access, including open and
close. Calls run in submission order. Closing drains already queued calls.
Subsequent calls return `Unavailable`.

## Files and deployment

Use a private local directory for each database. Opening a symlink or an
environment containing unrelated databases fails. The Node provider uses
the `voyd_storage_v1` named database in the [lmdb package](https://github.com/kriszyp/lmdb-js).
Its prebuilt binaries use LMDB file format 2. Voyd's native Wasmtime host
uses format 1. **Give Node and Wasmtime separate directories.** Opening an
incompatible environment fails. To move data between hosts, export and
import application records through the storage API.

Deploy the package with its worker entry point and native `lmdb` dependency.
When bundling a server, leave `@voyd-lang/storage-lmdb` external so Node can
resolve the worker beside the package entry point.
