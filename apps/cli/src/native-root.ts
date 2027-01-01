import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const bundled = join(import.meta.dirname, "native");
export const packaged = existsSync(join(bundled, "revision"));
export const nativeRoot = packaged
  ? bundled
  : resolve(import.meta.dirname, "../../../native");

export async function nativeCache() {
  return packaged
    ? join(
        process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
        "voyd",
        "native",
        (await readFile(join(nativeRoot, "revision"), "utf8")).trim(),
      )
    : join(nativeRoot, "target");
}
