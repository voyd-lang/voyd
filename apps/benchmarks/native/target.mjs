import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { build, goBinary, goSchedulers, root } from "../runner/build.mjs";

const folder = join(root, "build/native");
const artifact = join(folder, "requests.wasm");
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
  const valid = [...defaults, "voyd", ...goTargets];
  if (names.some((name) => !valid.includes(name)))
    throw Error("Select native comparison targets from " + valid);
  if (names.some((name) => goTargets.includes(name))) build("go", "requests");
  if (names.every((name) => goTargets.includes(name) || name === "javascript"))
    return;
  build("voyd");
  mkdirSync(folder, { recursive: true });
  const { createSdk } = await import("@voyd-lang/sdk");
  const result = await createSdk().compile({
    entryPath: join(root, "voyd/requests.voyd"),
    optimize: true,
  });
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  writeFileSync(artifact, result.wasm);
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
    copyFileSync(join(folder, "release/voyd-native-bench"), join(folder, name));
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

export function nativeTarget(name, service) {
  if (name === "node-wasm")
    return {
      name,
      command: process.execPath,
      nodeResources: true,
      args: ["native/node.mjs", service, artifact],
    };
  let start;
  return {
    name,
    command: goTargets.includes(name)
      ? goBinary("requests")
      : join(folder, name),
    args: [service],
    async afterWarmup(_port, child) {
      start = await snapshot(child);
    },
    async audit(_port, child) {
      const metrics = await snapshot(child);
      metrics.cpuUs -= start.cpuUs;
      return metrics;
    },
  };
}
