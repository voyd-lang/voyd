import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createSdk } from "@voyd-lang/sdk";
import type { Options } from "./commands.js";
import type { ListenerOptions } from "./serve.js";
import { checkCompilation } from "./diagnostics.js";
import { entryFile } from "./files.js";

type BuildOptions = { target: "wasm" | "native"; aot?: boolean; out?: string };
const executable = process.platform === "win32" ? ".exe" : "";

export const build = async (
  path: string,
  options: Options,
  build: BuildOptions,
) => {
  const native = build.target === "native";
  if (build.aot && !native) throw new Error("--aot requires --target native");
  const input = entryFile(path);
  const file = basename(input, extname(input));
  const out = resolve(
    build.out ?? join("build", file + (native ? executable : ".wasm")),
  );
  if (out === input || out.endsWith(".voyd"))
    throw new Error("Choose an output path separate from the source");
  const wasm = await compile(input, options);
  await mkdir(dirname(out), { recursive: true });
  await temporary(dirname(out), async (dir) => {
    const artifact = join(dir, "app.wasm");
    await writeFile(artifact, wasm);
    if (!native) return rename(artifact, out);
    const image = await cargo({ dir, artifact, aot: build.aot });
    const staged = join(dir, "app" + executable);
    // Cargo can hard-link a cached product. The user owns a distinct copy.
    await copyFile(image, staged);
    await rename(staged, out);
  });
  console.log(out);
};

export const runNative = async (
  path: string,
  options: Options,
  listener?: ListenerOptions,
) => {
  if (
    options.allowAdapter.length ||
    options.allowCapability.length ||
    listener?.requestAdapter.length ||
    listener?.requestCapability.length
  )
    throw new Error(
      "JavaScript package adapters require --runtime node. Native hosts can supply Rust effect grants.",
    );
  const emitted = options.runWasm || (listener && extname(path) === ".wasm");
  const input = emitted ? resolve(path) : entryFile(path);
  const args = ["--entry", options.entry];
  if (options.args) args.push("--args", JSON.stringify(options.args));
  if (options.allowOutput) args.push("--allow-output");
  if (options.allowInput) args.push("--allow-input");
  if (options.allowTime) args.push("--allow-time");
  if (options.measure) args.push("--measure");
  if (listener) {
    args.push("--serve", "--host", listener.host);
    if (listener.port !== undefined) args.push("--port", String(listener.port));
    if (listener.maxBodyBytes !== undefined)
      args.push("--max-body-bytes", String(listener.maxBodyBytes));
    if (listener.openapi === false) args.push("--no-openapi");
    if (listener.requestOutput) args.push("--request-output");
    if (listener.requestTime) args.push("--request-time");
    if (listener.client) args.push("--client", resolve(listener.client));
  }
  await temporary(tmpdir(), async (dir) => {
    const file = emitted ? input : join(dir, "app.wasm");
    if (!emitted) await writeFile(file, await compile(input, options));
    const runner = process.env.VOYD_NATIVE_RUNNER ?? (await cargo({ dir }));
    process.exitCode = await command(runner, [file, ...args]);
  });
};

const compile = async (entryPath: string, options: Options) => {
  const result = await createSdk().compile({
    entryPath,
    pkgDirs: options.pkgDir,
    optimizationLevel: options.opt ? "release" : options.optLevel,
    instrument: options.measure,
  });
  checkCompilation(result);
  return result.wasm;
};

// Cargo owns dependency locking and reuse. Give each build a private final
// target directory so concurrent apps can never copy each other's image.
const cargo = async ({
  dir,
  artifact,
  aot,
}: {
  dir: string;
  artifact?: string;
  aot?: boolean;
}) => {
  const bundled = join(import.meta.dirname, "native");
  const source = resolve(import.meta.dirname, "../../../native");
  const packaged = existsSync(join(bundled, "revision"));
  const root = packaged ? bundled : source;
  const cache = packaged
    ? join(
        process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
        "voyd",
        "native",
        (await readFile(join(root, "revision"), "utf8")).trim(),
      )
    : join(root, "target");
  const name = artifact ? "voyd-image" : "voyd-native";
  const args = [
    "build",
    "--release",
    "--locked",
    "--quiet",
    "-p",
    artifact ? "voyd-image" : "voyd-runner",
    "--bin",
    name,
  ];
  if (aot) args.push("--no-default-features", "--features", "aot");
  const target = join(dir, "target");
  const status = await command("cargo", args, {
    cwd: root,
    env: {
      ...process.env,
      VOYD_APP: artifact,
      CARGO_TARGET_DIR: target,
      CARGO_BUILD_BUILD_DIR: cache,
    },
  }).catch((error) => {
    if (error.code === "ENOENT")
      throw new Error(
        "Native builds need Cargo and Rust 1.97 or newer on PATH.",
      );
    throw error;
  });
  if (status) throw new Error("Failed to build " + name + " with Cargo");
  return join(target, "release", name + executable);
};

const temporary = async (
  parent: string,
  run: (dir: string) => Promise<void>,
) => {
  const dir = await mkdtemp(join(parent, ".voyd-native-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const command = (
  file: string,
  args: string[],
  settings?: { cwd: string; env: NodeJS.ProcessEnv },
) =>
  new Promise<number>((complete, reject) => {
    const child = spawn(file, args, { ...settings, stdio: "inherit" });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const forwards = signals.map((signal) => {
      const forward = () => child.kill(signal);
      process.on(signal, forward);
      return () => process.off(signal, forward);
    });
    child.once("error", reject);
    child.once("close", (status, signal) => {
      forwards.forEach((remove) => remove());
      complete(status ?? (signal === "SIGINT" ? 130 : 1));
    });
  });
