import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const bundled = join(import.meta.dirname, "native");
export const packaged = existsSync(join(bundled, "revision"));
export const nativeRoot = packaged
  ? bundled
  : resolve(import.meta.dirname, "../../../native");
