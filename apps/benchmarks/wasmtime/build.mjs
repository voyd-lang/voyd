import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { build, root } from "../runner/build.mjs";
import { benchmarkSdk, voydTargets } from "../runner/compiler.mjs";

export const binary = join(root, "build/wasmtime/release/voyd-wasmtime-bench");
// The engine drivers start separate V8 processes. All of them must see
// the same compiler's artifacts, even when both builds are on disk.
export const compiler = process.env.VOYD_BENCH_COMPILER ?? "voyd";
if (!voydTargets.includes(compiler))
  throw Error("Expected " + voydTargets.join(" or "));
export const dir = join(
  root,
  "build/wasmtime",
  compiler === "voyd" ? "guest" : "guest-selfhost",
);
export const readModule = (name, folder = dir) =>
  new WebAssembly.Module(readFileSync(join(folder, name + ".wasm")));

export async function prepare() {
  build("voyd");
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      "wasmtime/Cargo.toml",
      "--target-dir",
      "build/wasmtime",
    ],
    { cwd: root, stdio: "inherit" },
  );
  const sdk = await benchmarkSdk(compiler);
  mkdirSync(dir, { recursive: true });
  for (const name of ["kernels", "ray", "ray-default", "requests"]) {
    const source =
      name === "kernels"
        ? "wasmtime/kernels.voyd"
        : "voyd/" + name.split("-")[0] + ".voyd";
    const result = await sdk.compile({
      entryPath: join(root, source),
      optimize: name !== "ray-default",
    });
    if (!result.success) throw Error(JSON.stringify(result.diagnostics));
    writeFileSync(join(dir, name + ".wasm"), result.wasm);
  }
  const app = readModule("requests");
  const { serverBridge } = await import("./server-bridge.mjs");
  const adapter = serverBridge(app);
  writeFileSync(join(dir, "server.wat"), adapter);
  for (const name of ["engine", "ray", "server"]) {
    const input = join(
      name === "server" ? dir : import.meta.dirname,
      name + ".wat",
    );
    execFileSync(
      binary,
      ["assemble", input, join(dir, name + "-bridge.wasm")],
      { stdio: "inherit" },
    );
  }
}
