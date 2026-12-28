import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { Directories, Fs } from "@voyd-lang/sdk/grants";

/** Bind exactly one operation, without touching the directory during inspection. */
export function filesystem(id: string, root: string) {
  if (!validDirectory(root)) throw new Error("Invalid grant directory");
  switch (id) {
    case Directories.readDir.contract.id:
      return Directories.readDir((path) =>
        attempt(path, async () => {
          await directory(root, path);
          const entries = await readdir(root, {
            withFileTypes: true,
            encoding: "buffer",
          });
          return entries
            .sort((a, b) => a.name.compare(b.name))
            .map((entry) => {
              if (!isUtf8(entry.name)) fail("UTF8");
              return {
                name: entry.name.toString(),
                is_file: entry.isFile(),
                is_dir: entry.isDirectory(),
              };
            });
        }),
      );
    case Directories.createDir.contract.id:
      return Directories.createDir((path) =>
        attempt(path, async () => {
          await directory(root, path, true);
          return {};
        }),
      );
    case Fs.read.contract.id:
      return Fs.read((path) =>
        attempt(path, async () => {
          const file = await child(root, path, false);
          try {
            return new Uint8Array(await file.readFile());
          } finally {
            await file.close();
          }
        }),
      );
    case Fs.write.contract.id:
      return Fs.write((path, bytes) =>
        attempt(path, async () => {
          const file = await child(root, path, true);
          try {
            // Never truncate before checking the opened file.
            await file.truncate();
            await file.writeFile(bytes);
            return {};
          } finally {
            await file.close();
          }
        }),
      );
    default:
      throw new Error("Unknown filesystem grant " + id);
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

async function directory(root: string, path: string, create = false) {
  if (path !== root && path !== root + "/") fail("EACCES");
  let current = "";
  for (const name of root.split("/")) {
    current = current ? current + "/" + name : name;
    if (create && current === root) {
      try {
        await mkdir(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const info = await lstat(current);
    if (info.isSymbolicLink()) fail("EACCES");
    if (!info.isDirectory()) fail("ENOTDIR");
  }
}

function regular(info: Stats) {
  if (info.isDirectory()) fail("EISDIR");
  if (!info.isFile() || info.nlink !== 1) fail("EACCES");
}

async function child(root: string, path: string, write: boolean) {
  if (!path.startsWith(root + "/") || !component(path.slice(root.length + 1)))
    fail("EACCES");
  await directory(root, root);
  try {
    regular(await lstat(path));
  } catch (error) {
    if (!write || (error as NodeJS.ErrnoException).code !== "ENOENT")
      throw error;
  }
  const mode = write
    ? constants.O_WRONLY | constants.O_CREAT
    : constants.O_RDONLY;
  const file = await open(
    path,
    mode | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    regular(await file.stat());
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

async function attempt<T>(path: string, run: () => Promise<T>) {
  try {
    return { $variant: "Ok" as const, value: await run() };
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code;
    const code =
      reason === "ELOOP" || reason === "EPERM" ? "EACCES" : (reason ?? "EIO");
    return {
      $variant: "Err" as const,
      error: { code, message: (messages[code] ?? "I/O error") + ": " + path },
    };
  }
}

const messages: Record<string, string> = {
  ENOSPC: "No space left",
  EROFS: "Read-only filesystem",
  ENOENT: "Path does not exist",
  EACCES: "Access denied",
  ENOTDIR: "Expected a directory",
  EISDIR: "Expected a regular file",
  UTF8: "Directory contains a non-UTF-8 name",
};
