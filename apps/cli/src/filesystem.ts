import { fork } from "node:child_process";
import { Directories, FileChanges, Fs } from "@voyd-lang/sdk/grants";
import type { Request, Response } from "./filesystem-worker.js";

type Entry = { name: string; is_file: boolean; is_dir: boolean };
type Unit = Record<string, never>;

/** One lazy filesystem worker per grant set. Inspection performs no I/O. */
export function filesystemGrants() {
  let worker: ReturnType<typeof connect> | undefined;

  return { grant, close: () => worker?.close() };

  function grant(id: string, root: string) {
    if (!validDirectory(root)) throw new Error("Invalid grant directory");

    function child(path: string) {
      const name = path.slice(root.length + 1);
      if (!path.startsWith(root + "/") || !component(name)) fail("EACCES");
      return name;
    }

    async function run<T = Unit>(path: string, request: () => Request) {
      try {
        const input = request();
        worker ??= connect();
        const reply = await worker.send(input);
        if ("code" in reply) fail(reply.code);
        return { $variant: "Ok" as const, value: reply.value as T };
      } catch (error) {
        const reason = (error as NodeJS.ErrnoException).code;
        const code =
          reason === "ELOOP" || reason === "EPERM"
            ? "EACCES"
            : (reason ?? "EIO");
        return {
          $variant: "Err" as const,
          error: {
            code,
            message: (messages[code] ?? "I/O error") + ": " + path,
          },
        };
      }
    }

    function directory(path: string, op: "list" | "create"): Request {
      if (path !== root && path !== root + "/") fail("EACCES");
      return { op, root };
    }

    switch (id) {
      case Directories.readDir.contract.id:
        return Directories.readDir((path) =>
          run<Entry[]>(path, () => directory(path, "list")),
        );
      case Directories.createDir.contract.id:
        return Directories.createDir((path) =>
          run(path, () => directory(path, "create")),
        );
      case Fs.read.contract.id:
        return Fs.read((path) =>
          run<Uint8Array>(path, () => ({
            op: "read",
            root,
            name: child(path),
          })),
        );
      case Fs.write.contract.id:
        return Fs.write((path, bytes) =>
          run(path, () => ({ op: "write", root, name: child(path), bytes })),
        );
      case FileChanges.removeFile.contract.id:
        return FileChanges.removeFile((path) =>
          run(path, () => ({ op: "remove_file", root, name: child(path) })),
        );
      case FileChanges.removeDir.contract.id:
        return FileChanges.removeDir((path) =>
          run(path, () => ({
            op: "remove_dir",
            root,
            name: child(path.replace(/\/$/, "")),
          })),
        );
      case FileChanges.rename.contract.id:
        return FileChanges.rename((path, to) =>
          run(path, () => ({
            op: "rename",
            root,
            name: child(path),
            to: child(to),
          })),
        );
      default:
        throw new Error("Unknown filesystem grant " + id);
    }
  }
}

export function validDirectory(path: string) {
  return path.split("/").every(component);
}

function component(name: string) {
  return (
    !!name &&
    name.isWellFormed() &&
    name !== "." &&
    name !== ".." &&
    !/[\\/:\0]/.test(name) &&
    (process.platform !== "win32" ||
      (!/[. ]$/.test(name) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)))
  );
}

// The worker processes requests synchronously in IPC order. A failed
// request is never retried automatically, even on worker disconnection.
function connect() {
  const module = import.meta.url.endsWith(".ts")
    ? "./filesystem-worker.ts"
    : "./filesystem-worker.js";
  const worker = fork(new URL(module, import.meta.url), {
    execArgv: [],
    serialization: "advanced",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const waiting: Array<(value: Response) => void> = [];
  worker.on("message", (reply: Response) => waiting.shift()?.(reply));
  function failPending() {
    for (const resolve of waiting.splice(0)) resolve({ code: "EIO" });
  }
  worker.on("error", failPending);
  worker.once("disconnect", failPending);
  return {
    send(input: Request) {
      return new Promise<Response>((resolve) => {
        if (!worker.connected) {
          resolve({ code: "EIO" });
          return;
        }
        waiting.push(resolve);
        worker.send(input);
      });
    },
    close() {
      if (worker.connected) worker.disconnect();
    },
  };
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

const messages: Record<string, string> = {
  ENOSPC: "No space left",
  EROFS: "Read-only filesystem",
  ENOENT: "Path does not exist",
  EACCES: "Access denied",
  ENOTDIR: "Expected a directory",
  EISDIR: "Expected a regular file",
  ENOTEMPTY: "Directory is not empty",
  UTF8: "Directory contains a non-UTF-8 name",
};
