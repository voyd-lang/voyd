// Node has no unlinkat/renameat. Pin the parent as this isolated process's
// working directory. Never chdir in the CLI, which can run other guest tasks.
// The parent sends only validated roots and single entry names.
import { join } from "node:path";
import { isUtf8 } from "node:buffer";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
  type Stats,
} from "node:fs";

export type Request = { root: string } & (
  | { op: "create" | "list" }
  | { op: "read"; name: string }
  | { op: "read_at"; name: string; offset: bigint; max: number }
  | { op: "remove_file" | "remove_dir"; name: string }
  | { op: "write" | "append"; name: string; bytes: Uint8Array }
  | { op: "rename"; name: string; to: string }
);
export type Response = { value: unknown } | { code: string };

const origin = process.cwd();
const base = lstatSync(".", { bigint: true });

let pinned: { root: string; info: BigIntStats } | undefined;

process.on("message", (input: Request) => {
  try {
    selectDirectory(input);
    const value = perform(input);
    process.send!({ value });
  } catch (error) {
    process.send!({ code: (error as NodeJS.ErrnoException).code ?? "EIO" });
  }
});

// Most builds use the same immediate child repeatedly. Reuse the pinned
// directory only while that name still identifies it. Resolve every
// component afresh for nested grants, where an ancestor could be a link.
function selectDirectory(input: Request) {
  if (pinned?.root === input.root && input.op !== "create") {
    const entry = lstatSync(join(origin, input.root), { bigint: true });
    if (entry.isDirectory() && sameDirectory(pinned.info, entry)) return;
  }
  pinned = undefined;
  process.chdir(origin);
  if (!sameDirectory(base, lstatSync(".", { bigint: true }))) fail("EACCES");
  if (!input.root) return; // An exact filename in the original working directory.
  const parts = input.root.split("/");
  for (const [i, part] of parts.entries()) {
    if (input.op === "create" && i === parts.length - 1) {
      try {
        mkdirSync(part);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const info = enter(part);
    if (parts.length === 1) pinned = { root: input.root, info };
  }
}

function enter(name: string) {
  const info = lstatSync(name, { bigint: true });
  if (info.isSymbolicLink()) fail("EACCES");
  if (!info.isDirectory()) fail("ENOTDIR");
  // Pin the inode across chdir on Unix. A symlink swap must never redirect
  // an operation, even if an attacker can recycle the original inode.
  const fd =
    process.platform === "win32"
      ? undefined
      : openSync(
          name,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
  try {
    process.chdir(name);
    const actual = lstatSync(".", { bigint: true });
    const expected = fd === undefined ? info : fstatSync(fd, { bigint: true });
    if (!sameDirectory(expected, actual)) fail("EACCES");
    return actual;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function sameDirectory(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

function perform(input: Request) {
  switch (input.op) {
    case "list":
      return readdirSync(".", { withFileTypes: true, encoding: "buffer" })
        .sort((a, b) => a.name.compare(b.name))
        .map((entry) => {
          if (!isUtf8(entry.name)) fail("UTF8");
          return {
            name: entry.name.toString(),
            is_file: entry.isFile(),
            is_dir: entry.isDirectory(),
          };
        });
    case "create":
      break;
    case "read":
    case "read_at":
    case "append":
    case "write": {
      const write = input.op === "write" || input.op === "append";
      file(input.name, write);
      const mode = write
        ? constants.O_WRONLY |
          constants.O_CREAT |
          (input.op === "append" ? constants.O_APPEND : 0)
        : constants.O_RDONLY;
      const fd = openSync(
        input.name,
        mode | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        // Never truncate before checking the opened file.
        regular(fstatSync(fd));
        if (input.op === "read") return new Uint8Array(readFileSync(fd));
        if (input.op === "read_at") {
          if (input.offset < 0n || input.max <= 0) fail("EINVAL");
          if (input.offset >= fstatSync(fd, { bigint: true }).size)
            return { $variant: "None" };
          const bytes = new Uint8Array(Math.min(input.max, 65536));
          const n = readSync(fd, bytes, 0, bytes.length, input.offset);
          return n === 0
            ? { $variant: "None" }
            : { $variant: "Some", value: bytes.slice(0, n) };
        }
        if (input.op === "write") ftruncateSync(fd);
        writeFileSync(fd, input.bytes);
      } finally {
        closeSync(fd);
      }
      break;
    }
    case "remove_dir": {
      const info = lstatSync(input.name);
      if (info.isFile()) fail("ENOTDIR");
      if (!info.isDirectory()) fail("EACCES");
      rmdirSync(input.name);
      break;
    }
    case "remove_file":
      file(input.name, false);
      unlinkSync(input.name);
      break;
    case "rename":
      file(input.name, false);
      file(input.to, true);
      renameSync(input.name, input.to);
      break;
  }
  return {};
}

function file(name: string, allowMissing: boolean) {
  const info = lstatSync(name, { throwIfNoEntry: false });
  if (info) regular(info);
  else if (!allowMissing) fail("ENOENT");
}

function regular(info: Stats) {
  if (info.isDirectory()) fail("EISDIR");
  if (!info.isFile() || info.nlink !== 1) fail("EACCES");
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
