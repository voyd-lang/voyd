import { build as bundle, transform, version } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { withAccounts } from "../requests/run.mjs";
import { root } from "./build.mjs";
import { benchmarkSdk, voydTargets } from "./compiler.mjs";
import { ray } from "./ray.mjs";
import { server } from "./server.mjs";

// Measure the actual files exercised by the verifier. Engines, compilers,
// client workers and the external accounts service are outside the package.
export async function sizes({ run, out, target }) {
  const rows = [];
  run.esbuild = version;
  for (const [name, result] of Object.entries(run.results)) {
    const node = name === "javascript" || voydTargets.includes(name);
    const workloads = node ? ["server", "ray", "requests"] : ["server", "ray"];
    for (const workload of workloads) {
      const pair = {};
      for (const optimized of [false, true]) {
        const mode = optimized ? "optimized" : "unoptimized";
        console.log("Building and checking", name, workload, mode);
        const built = target(name, workload, optimized);
        const dir = join(out, "build", name, workload, mode);
        mkdirSync(dir, { recursive: true });
        const artifact = node
          ? await nodePackage({ dir, name, workload, optimized })
          : executable(built);
        const verified = await verify({
          launch: artifact.launch,
          workload,
          profile: run.profile,
          dir,
        });
        pair[mode] = { ...artifact.size, verified };
      }
      result[workload] = pair;
      rows.push({
        name,
        workload,
        "unoptimized B": pair.unoptimized.bytes,
        "optimized B": pair.optimized.bytes,
        "optimized gzip B": pair.optimized.gzip,
        "optimized with launcher B": pair.optimized.packageBytes,
      });
    }
  }
  const path = join(out, "results.json");
  writeFileSync(path, JSON.stringify(run, null, 2) + "\n");
  console.table(rows);
  console.log("Verified sizes saved in", path);
}

function executable(launch) {
  const file = launch.name === "java" ? launch.args.at(-1) : launch.command;
  return { launch, size: footprint(readFileSync(file)) };
}

const platform = { platform: "node", format: "esm", target: "node26" };

async function nodePackage({ dir, name, workload, optimized }) {
  const voyd = voydTargets.includes(name);
  const app = voyd
    ? await compileWasm(name, workload, optimized)
    : await javascript(workload, optimized);
  const entry = voyd ? (workload === "ray" ? "ray" : "web") : "javascript";
  const output = join(dir, "run.mjs");
  const host = await bundle({
    ...platform,
    stdin: {
      contents: `import { ${workload} } from "./${entry}.mjs"; await ${workload}();`,
      resolveDir: join(root, "sizes"),
    },
    external: ["./app.mjs"],
    bundle: true,
    minify: true,
    metafile: true,
    outfile: output,
  });
  if (
    Object.keys(host.metafile.inputs).some((path) =>
      /\/(binaryen|compiler)\//.test(path),
    )
  )
    throw Error("Compiler included in precompiled host");
  writeFileSync(join(dir, voyd ? "app.wasm" : "app.mjs"), app);
  const size = footprint(app, readFileSync(output));
  if (voyd) {
    const { ABI_SECTION } = await import("@voyd-lang/lib/abi.js");
    const module = new WebAssembly.Module(app);
    const [abi] = WebAssembly.Module.customSections(module, ABI_SECTION);
    size.abiPayloadBytes = abi.byteLength;
    const [sourceMap] = WebAssembly.Module.customSections(
      module,
      "sourceMappingURL",
    );
    size.sourceMapBytes = sourceMap?.byteLength ?? 0;
  }
  return { launch: { name, command: process.execPath, args: [output] }, size };
}

async function compileWasm(name, workload, optimize) {
  const sdk = await benchmarkSdk(name);
  const result = await sdk.compile({
    entryPath: join(root, "voyd", workload + ".voyd"),
    optimize,
  });
  if (!result.success) throw Error(JSON.stringify(result.diagnostics));
  return result.wasm;
}

async function javascript(workload, optimized) {
  const source = readFileSync(join(root, "javascript", workload + ".mjs"));
  if (!optimized) return source;
  const result = await transform(source, { ...platform, minify: true });
  return Buffer.from(result.code);
}

function footprint(app, launcher) {
  const bytes = app.byteLength;
  const gzip = gzipSync(app, { level: 9 }).byteLength;
  const launcherBytes = launcher?.byteLength ?? 0;
  const launcherGzip = launcher
    ? gzipSync(launcher, { level: 9 }).byteLength
    : 0;
  return {
    bytes,
    gzip,
    launcherBytes,
    launcherGzip,
    packageBytes: bytes + launcherBytes,
    packageGzip: gzip + launcherGzip,
  };
}

async function verify({ launch, workload, profile, dir }) {
  if (workload === "ray") {
    const { hashes } = ray(launch, profile.ray, dir);
    return { hashes };
  }
  if (workload === "server") {
    await server(launch, profile.server);
    return { http: true };
  }
  return withAccounts(
    { out: dir, concurrency: profile.server.concurrency },
    async (service) => {
      const { audit } = await server(
        { ...launch, args: [...launch.args, service] },
        { ...profile.server, workload: "mixed" },
      );
      return audit;
    },
  );
}
