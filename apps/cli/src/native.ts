import { spawn } from "node:child_process";
import { nativeRoot as root, nativeCache } from "./native-root.js";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  findVoydNativePackageProviders,
  findStorageAdapter,
  runTestCases,
  type TestCase,
  type VoydNativePackageProvider,
} from "@voyd-lang/sdk";
import { readArtifact } from "@voyd-lang/sdk/js-host";
import { linkedProject } from "./native-project.js";
import type { SourceOptions, InvocationOptions } from "./commands.js";
import { storageConfig } from "./storage.js";
import {
  nativePolicy,
  usesStorage,
  authOperations,
  type ExecutionContext,
} from "./grants.js";
import type { ListenerOptions } from "./serve.js";
import { compileSource } from "./execute.js";
import { entryFile } from "./files.js";

type BuildOptions = SourceOptions & {
  instrument?: boolean;
  target: "wasm" | "native";
  aot?: boolean;
  out?: string;
  includeAdapter: string[];
  includeStorage?: string;
};
const executable = process.platform === "win32" ? ".exe" : "";

export const build = async (path: string, build: BuildOptions) => {
  const native = build.target === "native";
  if (build.aot && !native) throw new Error("--aot requires --target native");
  if (build.includeStorage && !native)
    throw new Error("--include-storage requires --target native");
  if (build.includeAdapter.length && !native)
    throw new Error("--include-adapter requires --target native");
  const input = entryFile(path);
  if (native && build.out === "-")
    throw new Error("Native builds require an output file");
  const file = basename(input, extname(input));
  const out = resolve(
    build.out ?? join("build", file + (native ? executable : ".wasm")),
  );
  if (out === input || out.endsWith(".voyd"))
    throw new Error("Choose an output path separate from the source");
  const { wasm, module } = await compileSource(input, build, {
    instrument: build.instrument,
  });
  if (build.out === "-") {
    process.stdout.write(wasm);
    return;
  }
  await mkdir(dirname(out), { recursive: true });
  await temporary(dirname(out), async (dir) => {
    const artifact = join(dir, "app.wasm");
    await writeFile(artifact, wasm);
    if (!native) return rename(artifact, out);
    const providers = await findVoydNativePackageProviders({
      startDir: dirname(input),
      interfaceIds: build.includeAdapter,
      wasm: module,
    });
    const linked = new Set(providers.flatMap((p) => p.interfaces));
    for (const id of build.includeAdapter) {
      if (!linked.has(id))
        throw new Error(
          `No compiled external declaration for --include-adapter ${id}`,
        );
    }
    const storageAdapter = build.includeStorage
      ? await nativeStorage(build.includeStorage, dirname(input))
      : undefined;
    const image = await cargo({
      dir,
      artifact,
      aot: build.aot,
      providers,
      storageAdapter,
      // A portable component can be the only caller of an adapter. The
      // external's own ID names the component, not the delegated operation.
      auth: readArtifact(module).sites.some(
        ({ operation }) =>
          operation?.id.startsWith("voyd.auth.") ||
          operation?.ports?.some((port) => port.id.startsWith("voyd.auth.")),
      ),
    });
    const staged = join(dir, "app" + executable);
    // Cargo can hard-link a cached product. The user owns a distinct copy.
    await copyFile(image, staged);
    await rename(staged, out);
  });
  console.log(out);
};

export async function runNative(
  context: ExecutionContext,
  options: InvocationOptions,
  listener?: ListenerOptions,
) {
  process.exitCode = await withRunner(context, listener, (runner, args) => {
    args.push("--entry", options.entry);
    if (options.args) args.push("--args", options.args.json);
    if (options.measure) args.push("--measure");
    return command(runner, args);
  });
}

/** Link once per file. Each test receives a new process and budget. */
export async function testNative(
  context: ExecutionContext,
  tests: readonly TestCase[],
) {
  return withRunner(context, undefined, (runner, args) =>
    runTestCases(tests, async ({ entryName }) => {
      let message = "";
      const status = await command(runner, [...args, "--entry", entryName], {
        machineOutput: context.machineOutput,
        onErrorText: (chunk) => {
          message = (message + chunk).slice(-64 * 1024);
        },
      });
      if (status)
        throw new Error(
          message.trim().replace(/^Error: /, "") ||
            `Native test exited with status ${status}`,
        );
      if (message) process.stderr.write(message);
    }),
  );
}

async function withRunner<T>(
  {
    input,
    wasm,
    module,
    plan,
    logLevel,
    storage,
    authAdapters,
  }: ExecutionContext,
  listener: ListenerOptions | undefined,
  invoke: (runner: string, args: string[]) => Promise<T>,
) {
  const args: string[] = [];
  if (logLevel) args.push("--log-level", logLevel);
  if (authAdapters) args.push("--auth-adapters", resolve(authAdapters));
  if (storage) args.push("--storage", resolve(storage));
  if (listener) {
    args.push("--serve", "--host", listener.host);
    if (listener.port !== undefined) args.push("--port", String(listener.port));
    if (listener.maxBodyBytes !== undefined)
      args.push("--max-body-bytes", String(listener.maxBodyBytes));
    if (listener.openapi) args.push("--openapi");
    if (listener.client) args.push("--client", resolve(listener.client));
    if (listener.web) args.push("--web", resolve(listener.web));
  }
  return temporary(tmpdir(), async (dir) => {
    // Execute the bytes we inspected even if the original file changes.
    const file = join(dir, "app.wasm");
    const permissions = join(dir, "grants.json");
    await writeFile(file, wasm);
    await writeFile(
      permissions,
      JSON.stringify(nativePolicy(plan, !!listener)),
    );
    const providers = await findVoydNativePackageProviders({
      interfaceIds: [...plan.providers.keys()],
      providers: plan.providers,
      startDir: dirname(input),
      wasm: module,
    });
    const crates = providers.filter((p) => p.kind === "native");
    for (const provider of providers) {
      if (provider.kind !== "portable") continue;
      for (const id of provider.interfaces)
        args.push("--portable-adapter", id, provider.file);
    }
    const config =
      storage && usesStorage(plan) ? await storageConfig(storage) : undefined;
    const storageAdapter =
      storage && config?.provider.startsWith("package:")
        ? await nativeStorage(
            config.provider.slice(8),
            dirname(resolve(storage)),
          )
        : undefined;
    const runner =
      (!crates.length && !storageAdapter && process.env.VOYD_NATIVE_RUNNER) ||
      (await cargo({
        dir,
        providers: crates,
        storageAdapter,
        auth: authOperations(plan).length > 0,
      }));
    return invoke(runner, [file, "--grants", permissions, ...args]);
  });
}

async function nativeStorage(name: string, startDir: string) {
  const provider = await findStorageAdapter(name, startDir);
  return { name, file: await provider.native() };
}

// Cargo owns dependency locking and reuse. Give each build a private final
// target directory so concurrent apps can never copy each other's image.
const cargo = async ({
  dir,
  artifact,
  aot,
  providers,
  storageAdapter,
  auth,
}: {
  auth: boolean;
  storageAdapter?: { name: string; file: string };
  dir: string;
  artifact?: string;
  aot?: boolean;
  providers: VoydNativePackageProvider[];
}) => {
  const cache = await nativeCache();
  const linked = providers.length > 0 || !!storageAdapter;
  const cwd = linked
    ? await linkedProject({
        cache,
        image: !!artifact,
        aot,
        providers,
        storageAdapter,
        auth,
      })
    : root;
  const name = linked ? "voyd-linked" : artifact ? "voyd-image" : "voyd-native";
  const args = [
    "build",
    "--release",
    "--locked",
    "--quiet",
    ...(linked ? [] : ["-p", artifact ? "voyd-image" : "voyd-runner"]),
    "--bin",
    name,
  ];
  if (aot && !linked) args.push("--no-default-features", "--features", "aot");
  if (auth && !linked) args.push("--features", "auth-adapters");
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
