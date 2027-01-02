import { fork } from "node:child_process";
import { Append, Read, ReadAt, Write } from "@voyd-lang/sdk/grants";
import type { Request, Response } from "./filesystem-worker.js";

type Entry = { name: string; is_file: boolean; is_dir: boolean };
type Unit = Record<string, never>;
type Chunk = { $variant: "None" } | { $variant: "Some"; value: Uint8Array };

/** One lazy filesystem worker per grant set. Inspection performs no I/O. */
export function filesystemGrants() {
  let worker: ReturnType<typeof connect> | undefined;

  return { grant, close: () => worker?.close() };

  function grant(id: string, patterns: string[]) {
    const authorize = fileScope(patterns);
    function child(path: string) {
      authorize(path);
      const slash = path.lastIndexOf("/");
      return {
        root: slash < 0 ? "" : path.slice(0, slash),
        name: path.slice(slash + 1),
      };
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
      const root = path.replace(/\/$/, "");
      authorize(root);
      return { op, root };
    }

    switch (id) {
      case Read.readDir.contract.id:
        return Read.readDir((path) =>
          run<Entry[]>(path, () => directory(path, "list")),
        );
      case Write.createDir.contract.id:
        return Write.createDir((path) =>
          run(path, () => directory(path, "create")),
        );
      case Read.read.contract.id:
        return Read.read((path) =>
          run<Uint8Array>(path, () => ({ op: "read", ...child(path) })),
        );
      case ReadAt.readAt.contract.id:
        return ReadAt.readAt((path, offset, max) =>
          run<Chunk>(path, () => ({
            op: "read_at",
            ...child(path),
            offset,
            max,
          })),
        );
      case Append.append.contract.id:
        return Append.append((path, bytes) =>
          run(path, () => ({ op: "append", ...child(path), bytes })),
        );
      case Write.write.contract.id:
        return Write.write((path, bytes) =>
          run(path, () => ({ op: "write", ...child(path), bytes })),
        );
      case Write.removeFile.contract.id:
        return Write.removeFile((path) =>
          run(path, () => ({ op: "remove_file", ...child(path) })),
        );
      case Write.removeDir.contract.id:
        return Write.removeDir((path) =>
          run(path, () => ({
            op: "remove_dir",
            ...child(path.replace(/\/$/, "")),
          })),
        );
      case Write.rename.contract.id:
        return Write.rename((path, to) =>
          run(path, () => {
            const source = child(path);
            const target = child(to);
            if (source.root !== target.root) fail("EACCES");
            return { op: "rename", ...source, to: target.name };
          }),
        );
      default:
        throw new Error("Unknown filesystem grant " + id);
    }
  }
}

// Groups authorize a directory, optionally its subtree. Operations match
// the actual argument. Convert directory groups to leaf patterns once.
export function filePattern(id: string, scope: string, group: boolean) {
  const base = scope.endsWith("/**") ? scope.slice(0, -3) : scope;
  if (
    !scope
      .split("/")
      .every(
        (part) => component(part) && (part === "**" || !part.includes("**")),
      ) ||
    (group && /[*?]/.test(base))
  )
    throw new Error("Invalid filesystem scope " + scope);
  if (id === Read.readDir.contract.id || id === Write.createDir.contract.id)
    return scope;
  return group || scope.endsWith("/**") ? scope + "/*" : scope;
}

function fileScope(patterns: string[]) {
  const rules = patterns.map((pattern) => pattern.split("/"));
  return (path: string) => {
    const parts = path.split("/");
    if (
      !parts.every(component) ||
      !rules.some((rule) =>
        matches(rule, parts, {
          star: "**",
          equals: (pattern, name) =>
            matches([...pattern], [...name], {
              star: "*",
              equals: (ch, value) => ch === "?" || ch === value,
            }),
        }),
      )
    )
      fail("EACCES");
  };
}

// Match a sequence of path components or Unicode scalars. Only the most
// recent wildcard needs a retry position. No regex or filesystem expansion.
function matches(
  pattern: string[],
  value: string[],
  { star, equals }: { star: string; equals: (a: string, b: string) => boolean },
) {
  let p = 0,
    v = 0,
    retry = -1,
    next = 0;
  while (v < value.length) {
    if (pattern[p] === star) {
      retry = ++p;
      next = v;
    } else if (p < pattern.length && equals(pattern[p], value[v])) {
      p++;
      v++;
    } else if (retry >= 0) {
      p = retry;
      v = ++next;
    } else return false;
  }
  while (pattern[p] === star) p++;
  return p === pattern.length;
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
  EINVAL: "Invalid argument",
  ENOTDIR: "Expected a directory",
  EISDIR: "Expected a regular file",
  ENOTEMPTY: "Directory is not empty",
  UTF8: "Directory contains a non-UTF-8 name",
};
