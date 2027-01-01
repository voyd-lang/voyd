import { lstatSync, mkdirSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { open } from "lmdb";
import {
  applyChange,
  collectionNames,
  fail,
  failure,
  maxValueBytes,
  ok,
  optional,
  prepareScan,
  validateChanges,
  validateCollection,
  validateKey,
  validateText,
  type Change,
  type Scan,
  type StoreErrorCode,
  type Versioned,
} from "@voyd-lang/sdk/storage";
import type { Command, LmdbOptions } from "./types.js";

const port = parentPort!;
const { path, namespace, collections } = workerData as Required<LmdbOptions>;
const allowed = collectionNames(collections);
mkdirSync(path, { mode: 0o700, recursive: true });
if (!lstatSync(path).isDirectory())
  throw new Error("Use a dedicated storage directory");
const environment = open<Buffer, Buffer>({
  path,
  maxDbs: 1,
  encoding: "binary",
  keyEncoding: "binary",
  noSubdir: false,
  overlappingSync: false,
});
const db = await openDatabase();
const maxKeySize =
  "maxKeySize" in db && typeof db.maxKeySize === "number" ? db.maxKeySize : 511;
const base = segment(namespace);
const persistent = Buffer.concat([base, Buffer.of(0)]);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const revisionBytes = 16;

port.on("message", async (command: Command | "close") => {
  if (command === "close") {
    await environment.close();
    port.close();
    return;
  }
  try {
    port.postMessage(execute(command));
  } catch (error) {
    port.postMessage(storageFailure(error));
  }
});
port.on("messageerror", () => port.postMessage(failure(undefined)));
port.postMessage("ready");

async function openDatabase() {
  try {
    return environment.transactionSync(() => {
      const records = environment.openDB({
        name: "voyd_storage_v1",
        encoding: "binary",
        keyEncoding: "binary",
      });
      // LMDB's root contains one key per named database. Abort creation
      // if this environment also holds e.g. the private auth database.
      if (environment.getKeysCount({ limit: 2 }) !== 1)
        throw new Error("Use a dedicated storage directory");
      return records;
    });
  } catch (error) {
    await environment.close();
    throw error;
  }
}

function execute(command: Command) {
  // LMDB otherwise reuses a snapshot for reads in the same event loop turn.
  // A different worker or process may have committed since the last request.
  db.resetReadTxn();
  switch (command.operation) {
    case "get": {
      const [collection, key] = command.args;
      const current = record(physical(prefix(collection), validateKey(key)));
      return ok(
        optional(
          current && { ...current, value: Uint8Array.from(current.value) },
        ),
      );
    }
    case "scanVersioned":
      return ok(scan(...command.args));
    case "commit":
      commit(...command.args);
      return ok({});
    case "persistentGet": {
      const value = db.get(physical(persistent, validateKey(command.args[0])));
      if (value && value.length > maxValueBytes) fail("LimitExceeded");
      return ok(optional(value === undefined ? undefined : utf8.decode(value)));
    }
    case "persistentSet": {
      const [key, value] = command.args;
      const encoded = physical(persistent, validateKey(key));
      validateText(value);
      db.putSync(encoded, Buffer.from(value));
      return ok({});
    }
    case "persistentRemove":
      db.removeSync(physical(persistent, validateKey(command.args[0])));
      return ok({});
  }
}

// Prefix lengths avoid collisions even when logical names contain NUL.
// Keep the variable-length record key last for bytewise cursor iteration.
function segment(name: string) {
  const bytes = Buffer.from(name);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function prefix(collection: string) {
  validateCollection(collection, allowed);
  return Buffer.concat([base, Buffer.of(1), segment(collection)]);
}

function physical(head: Buffer, key: Uint8Array) {
  if (head.length + key.length > maxKeySize) fail("InvalidKey");
  return Buffer.concat([head, key]);
}

// Only a caller returning data to the guest needs to copy the value.
// getBinaryFast borrows a buffer until the next database operation and
// exposes the stored size in length, not the backing buffer's byteLength.
function record(key: Buffer): Versioned | undefined {
  const stored = db.getBinaryFast(key);
  if (stored === undefined) return;
  if (stored.length < revisionBytes) fail("Failed");
  if (stored.length > maxValueBytes + revisionBytes) fail("LimitExceeded");
  return {
    revision: Buffer.from(stored.subarray(0, revisionBytes)).toString("hex"),
    value: stored.subarray(revisionBytes, stored.length),
  };
}

function scan(collection: string, query: Scan) {
  const head = prefix(collection);
  const page = prepareScan({ collection, namespace, query });
  if (page.empty) return page.finishVersioned();
  const lower = physical(head, page.lower);
  // No UTF-8 key starts with FF. An unbounded scan still stops before any
  // neighboring collection, regardless of the direction of traversal.
  const upper = physical(head, page.upper ?? Buffer.of(0xff));
  const range = page.reverse
    ? {
        start: upper,
        exclusiveStart: true,
        end: lower,
        inclusiveEnd: !page.lowerOpen,
        reverse: true,
      }
    : { start: lower, exclusiveStart: page.lowerOpen, end: upper };
  for (const { key, value } of db.getRange(range)) {
    if (
      !head.equals(key.subarray(0, head.length)) ||
      value.length < revisionBytes
    )
      fail("Failed");
    if (
      !page.add(
        key.subarray(head.length),
        value.subarray(revisionBytes),
        value.subarray(0, revisionBytes).toString("hex"),
      )
    )
      break;
  }
  return page.finishVersioned();
}

function commit(changes: readonly Change[]) {
  validateChanges(changes, allowed);
  const keys = changes.map(({ collection, key }) =>
    physical(prefix(collection), validateKey(key)),
  );
  // Check all guards against one initial state, then apply mutations in order.
  // Throwing inside transactionSync aborts the entire transaction.
  db.transactionSync(() => {
    changes.forEach((change, i) => {
      if (change.$variant === "CheckRevision")
        applyChange(change, record(keys[i]));
    });
    changes.forEach((change, i) => {
      if (change.$variant === "CheckRevision") return;
      const key = keys[i];
      const insert = change.$variant === "Insert";
      const row = applyChange(change, insert ? record(key) : undefined);
      if (row === undefined) db.removeSync(key);
      else
        db.putSync(
          key,
          Buffer.concat([Buffer.from(row.revision, "hex"), row.value]),
          { noOverwrite: insert },
        );
    });
  });
}

function storageFailure(error: unknown) {
  const err = (code: StoreErrorCode) =>
    ({ $variant: "Err", error: { $variant: code } }) as const;
  if (error instanceof Error) {
    if (/MDB_MAP_FULL|MDB_TXN_FULL|ENOSPC|EDQUOT/.test(error.message))
      return err("QuotaExceeded");
    if (/MDB_READERS_FULL|MDB_MAP_RESIZED/.test(error.message))
      return err("Unavailable");
    if (/MDB_KEYEXIST/.test(error.message)) return err("Conflict");
    if (/MDB_BAD_VALSIZE/.test(error.message)) return err("InvalidKey");
    if (/EPERM|EACCES/.test(error.message)) return err("Denied");
  }
  return failure(error);
}
