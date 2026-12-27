import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Installed packages contain dist. In a checkout vt runs the live sources. */
export async function launch({ preferSource = false } = {}) {
  const source = new URL("../src/cli.ts", import.meta.url);
  const distribution = new URL("../dist/cli.js", import.meta.url);
  const development =
    process.env.VOYD_USE_SRC === "1" || process.env.VOYD_DEV === "1";
  const useDist = !development && process.env.VOYD_USE_DIST === "1";
  const useSource =
    !useDist &&
    existsSync(source) &&
    (development || preferSource || !existsSync(distribution));

  if (!useSource) {
    if (!existsSync(distribution)) {
      console.error(
        "Voyd CLI build missing. Run npx turbo run build --filter=@voyd-lang/cli...",
      );
      process.exitCode = 1;
      return;
    }
    await import(distribution.href);
    return;
  }

  // Resolve from this package even for entry files outside the checkout.
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(source),
      ...process.argv.slice(2),
    ],
    {
      stdio: "inherit",
      // Scope checkout paths to this tsx process. Third-party packages
      // retain their normal installed exports even when loaded by vt.
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: fileURLToPath(
          new URL("../../../tsconfig.dev.json", import.meta.url),
        ),
      },
    },
  );
  const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => {
    const forward = () => child.kill(signal);
    process.on(signal, forward);
    return [signal, forward];
  });
  child.once("error", (error) => console.error(error.message));
  child.once("close", (code, signal) => {
    for (const [name, forward] of handlers) process.off(name, forward);
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}
