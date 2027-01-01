import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { nativeCache, nativeRoot } from "./native-root.js";

/** Build only the shared service when the Node listener opts into auth.
 * Deployments can supply a prebuilt, trusted executable without Cargo. */
export async function authBinary(): Promise<string> {
  if (process.env.VOYD_AUTH_BINARY) {
    if (!isAbsolute(process.env.VOYD_AUTH_BINARY))
      throw new Error("VOYD_AUTH_BINARY must be an absolute path.");
    return process.env.VOYD_AUTH_BINARY;
  }
  const cache = await nativeCache();
  try {
    await promisify(execFile)(
      "cargo",
      [
        "build",
        "--release",
        "--locked",
        "--quiet",
        "-p",
        "voyd-auth",
        "--bin",
        "voyd-auth",
      ],
      {
        cwd: nativeRoot,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: cache,
          CARGO_BUILD_BUILD_DIR: cache,
        },
      },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(
        "Install Cargo or set VOYD_AUTH_BINARY to a built voyd-auth executable.",
      );
    throw error;
  }
  return join(
    cache,
    "release",
    process.platform === "win32" ? "voyd-auth.exe" : "voyd-auth",
  );
}
