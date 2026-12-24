import { spawn } from "node:child_process";
import { nativeRoot as root, packaged } from "./native-root.js";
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
import {
  createSdk,
  findVoydNativePackageProviders,
  runTestCases,
  type TestCase,
  type VoydNativePackageProvider,
} from "@voyd-lang/sdk";
import { linkedProject } from "./native-project.js";
import type { Options } from "./commands.js";
import type { ListenerOptions } from "./serve.js";
import { checkCompilation } from "./diagnostics.js";
import { entryFile } from "./files.js";

type BuildOptions = {
  target: "wasm" | "native";
  aot?: boolean;
  out?: string;
  includeAdapter: string[];
};
const executable = process.platform === "win32" ? ".exe" : "";

export const build = async (
  path: string,
  options: Options,
  build: BuildOptions,
) => {
  const native = build.target === "native";
  if (build.aot && !native) throw new Error("--aot requires --target native");
  if (build.includeAdapter.length && !native)
    throw new Error("--include-adapter requires --target native");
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
    const providers = await findVoydNativePackageProviders({
      startDir: dirname(input),
      interfaceIds: build.includeAdapter,
      wasm,
    });
    const linked = new Set(providers.flatMap((p) => p.interfaces));
    for (const id of build.includeAdapter) {
      if (!linked.has(id))
        throw new Error(
          `No compiled external declaration for --include-adapter ${id}`,
        );
    }
    const image = await cargo({ dir, artifact, aot: build.aot, providers });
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
  const emitted = options.runWasm || (listener && extname(path) === ".wasm");
  const input = emitted ? resolve(path) : entryFile(path);
  const wasm = emitted ? await readFile(input) : await compile(input, options);
  process.exitCode = await withRunner(
    { input, wasm, options, emitted, listener },
    (runner, args) => {
      args.push("--entry", options.entry);
      if (options.args) args.push("--args", options.args.json);
      if (options.measure) args.push("--measure");
      return command(runner, args);
    },
  );
};

type Invocation = {
  input: string;
  wasm: Uint8Array;
  options: Options;
  emitted?: boolean;
  listener?: ListenerOptions;
};

/** Reuse one compilation and linkage per file. Give each test its own
 * process so a trap or a stateful provider cannot affect the next test. */
export const testNative = ({
  tests,
  machineOutput,
  ...invocation
}: Invocation & { tests: readonly TestCase[]; machineOutput: boolean }) =>
  withRunner(invocation, (runner, args) =>
    runTestCases(tests, async ({ entryName }) => {
      let message = "";
      const status = await command(runner, [...args, "--entry", entryName], {
        machineOutput,
        onErrorText: (chunk) => {
          message = (message + chunk).slice(-64 * 1024);
        },
      });
      if (status) {
        // Rust's main already prefixes its diagnostic with the error type.
        const detail = message.trim().replace(/^Error: /, "");
        throw new Error(detail || `Native test exited with status ${status}`);
      }
      if (message) process.stderr.write(message);
    }),
  );

const withRunner = async <T>(
  { input, wasm, options, emitted, listener }: Invocation,
  invoke: (runner: string, args: string[]) => Promise<T>,
) => {
  const args: string[] = [];
  if (options.allowOutput) args.push("--allow-output");
  if (options.allowInput) args.push("--allow-input");
  if (options.allowTime) args.push("--allow-time");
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
  return temporary(tmpdir(), async (dir) => {
    const file = emitted ? input : join(dir, "app.wasm");
    if (!emitted) await writeFile(file, wasm);
    const providers = await findVoydNativePackageProviders({
      interfaceIds: [
        ...options.allowAdapter,
        ...(listener?.requestAdapter ?? []),
      ],
      startDir: dirname(input),
      wasm,
    });
    const selected = new Set(providers.flatMap((p) => p.interfaces));
    const grant = (flag: string, ids: string[], filter = false) => {
      for (const id of ids)
        if (!filter || selected.has(id)) args.push(`--${flag}=${id}`);
    };
    grant("allow-adapter", options.allowAdapter, true);
    grant("allow-capability", options.allowCapability);
    if (listener) {
      grant("request-adapter", listener.requestAdapter, true);
      grant("request-capability", listener.requestCapability);
    }
    const crates = providers.filter((p) => p.kind === "native");
    for (const provider of providers) {
      if (provider.kind !== "portable") continue;
      for (const id of provider.interfaces)
        args.push("--portable-adapter", id, provider.file);
    }
    const runner =
      (!crates.length && process.env.VOYD_NATIVE_RUNNER) ||
      (await cargo({ dir, providers: crates }));
    return invoke(runner, [file, ...args]);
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
  providers,
}: {
  dir: string;
  artifact?: string;
  aot?: boolean;
  providers: VoydNativePackageProvider[];
}) => {
  const cache = packaged
    ? join(
        process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
        "voyd",
        "native",
        (await readFile(join(root, "revision"), "utf8")).trim(),
      )
    : join(root, "target");
  const linked = providers.length > 0;
  const cwd = linked
    ? await linkedProject({ cache, image: !!artifact, aot, providers })
    : root;
  const name = linked ? "voyd-linked" : artifact ? "voyd-image" : "voyd-native";
  const args = [
    "build",
    "--release",
    "--locked",
    "--quiet",
    "-p",
    linked ? "voyd-linked" : artifact ? "voyd-image" : "voyd-runner",
    "--bin",
    name,
  ];
  if (aot && !linked) args.push("--no-default-features", "--features", "aot");
  const target = join(dir, "target");
  const status = await command("cargo", args, {
    cwd,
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

const temporary = async <T>(
  parent: string,
  run: (dir: string) => Promise<T>,
) => {
  const dir = await mkdtemp(join(parent, ".voyd-native-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const command = (
  file: string,
  args: string[],
  settings: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    machineOutput?: boolean;
    onErrorText?: (chunk: string) => void;
  } = {},
) =>
  new Promise<number>((complete, reject) => {
    const { machineOutput, onErrorText, ...spawnOptions } = settings;
    const child = spawn(file, args, {
      ...spawnOptions,
      stdio: [
        "inherit",
        machineOutput ? 2 : "inherit",
        onErrorText ? "pipe" : "inherit",
      ],
    });
    if (onErrorText) child.stderr?.setEncoding("utf8").on("data", onErrorText);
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
