import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { build, goBinary, goSchedulers, root } from "../runner/build.mjs";
import { benchmarkSdk } from "../runner/compiler.mjs";

const defaultFolder = join(root, "build/native");
const selfhostFolder = join(defaultFolder, "selfhost");
const engines = ["native", "native-jit", "node-wasm"];
export const selfhostTargets = engines.map((name) => name + "-selfhost");
export const quoteTargets = [...engines, ...selfhostTargets].filter((name) =>
  name.startsWith("native"),
);
export const defaults = [
  "javascript",
  "node-wasm",
  "native",
  "native-jit",
  "rust",
  "rust-poll",
];

export const goTargets = [...goSchedulers.keys()];

export async function prepareNative(names) {
  const valid = [...defaults, ...selfhostTargets, "voyd", ...goTargets];
  if (names.some((name) => !valid.includes(name)))
    throw Error("Select native comparison targets from " + valid);
  if (names.some((name) => goTargets.includes(name))) build("go", "requests");
  if (names.every((name) => goTargets.includes(name) || name === "javascript"))
    return;
  await prepareApps(names, "requests");
}

export async function prepareQuotes(names) {
  return prepareApps(
    names.filter((name) => quoteTargets.includes(name)),
    "server",
  );
}

// The AOT and JIT executables for each compiler embed identical release
// Wasm. Keep the same binaries for every measured condition.
async function prepareApps(names, app) {
  const targets = new Map();
  build("voyd");
  for (const selfhost of [false, true]) {
    const selected = names.filter(
      (name) => selfhostTargets.includes(name) === selfhost,
    );
    const normalized = selected.map((name) => name.replace(/-selfhost$/, ""));
    if (
      !normalized.some(
        (name) => engines.includes(name) || name.startsWith("rust"),
      )
    )
      continue;
    const compiler = selfhost ? "voyd-selfhost" : "voyd";
    const sdk = await benchmarkSdk(compiler);
    const result = await sdk.compile({
      entryPath: join(root, "voyd", app + ".voyd"),
      optimize: true,
    });
    if (!result.success) throw Error(JSON.stringify(result.diagnostics));
    const folder =
      app === "server"
        ? join(defaultFolder, "quotes", compiler)
        : selfhost
          ? selfhostFolder
          : defaultFolder;
    linkApp(normalized, result.wasm, folder, app);
    if (app === "server") {
      selected.forEach((name, index) =>
        targets.set(name, {
          name,
          version: `Wasmtime, ${compiler}`,
          command: join(folder, normalized[index]),
          args: [],
        }),
      );
    }
  }
  return targets;
}

export function linkRequests(names, wasm, folder = defaultFolder) {
  linkApp(names, wasm, folder, "requests");
}

// Keep each compiler's Wasm and the native executable linked from it together.
function linkApp(names, wasm, folder, app) {
  mkdirSync(folder, { recursive: true });
  const artifact = join(folder, app + ".wasm");
  writeFileSync(artifact, wasm);
  const cargo = (project, args = []) =>
    execFileSync(
      "cargo",
      [
        "build",
        "--locked",
        "--release",
        "--manifest-path",
        project + "/Cargo.toml",
        "--target-dir",
        "build/" + project,
        ...args,
      ],
      {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, VOYD_APP: artifact },
      },
    );
  if (names.includes("rust") || names.includes("rust-poll")) cargo("wasmtime");
  for (const name of ["native", "native-jit"]) {
    if (!names.includes(name)) continue;
    cargo(
      "native",
      name === "native"
        ? []
        : ["--no-default-features", "--features", "compiler"],
    );
    copyFileSync(
      join(defaultFolder, "release/voyd-native-bench"),
      join(folder, name),
    );
  }
}

// Out-of-band accounting leaves the production HTTP router unmodified.
async function snapshot(child) {
  const reader = createInterface({ input: child.stdout });
  try {
    const reply = once(reader, "line", { signal: AbortSignal.timeout(5000) });
    child.kill("SIGUSR1");
    const [line] = await reply;
    if (!line.startsWith("AUDIT ")) throw Error(line);
    return JSON.parse(line.slice(6));
  } finally {
    reader.close();
  }
}

export function nativeTarget(name, service, folder = defaultFolder) {
  if (selfhostTargets.includes(name))
    return {
      ...nativeTarget(name.replace(/-selfhost$/, ""), service, selfhostFolder),
      name,
    };
  if (name === "node-wasm")
    return {
      name,
      command: process.execPath,
      nodeResources: true,
      args: ["native/node.mjs", service, join(folder, "requests.wasm")],
    };
  return {
    name,
    command: goTargets.includes(name)
      ? goBinary("requests")
      : join(folder, name),
    args: [service],
    afterWarmup: (_port, child) => snapshot(child),
    audit: (_port, child) => snapshot(child),
  };
}
