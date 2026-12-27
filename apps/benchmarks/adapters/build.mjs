// Use an installed fixture so package lookup and packaging match real consumers.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { benchmarkSeed, voydTargets } from "../runner/compiler.mjs";

const root = resolve(import.meta.dirname, "../../..");
// The adapter workflow uses the public CLI, which defaults to self-hosting.
// Switch only the application compiler, keeping the provider identical.
const compiler = process.env.VOYD_BENCH_COMPILER ?? "voyd-selfhost";
if (!voydTargets.includes(compiler))
  throw Error("Expected " + voydTargets.join(" or "));
const flags = compiler === "voyd" ? ["--compiler", await benchmarkSeed()] : [];
const out = join(root, "apps/benchmarks/build/adapters");
const pkg = join(out, "node_modules/values");
mkdirSync(pkg, { recursive: true });
cpSync(join(import.meta.dirname, "provider"), pkg, { recursive: true });
cpSync(join(import.meta.dirname, "main.voyd"), join(out, "main.voyd"));
const cli = (...args) =>
  execFileSync(process.execPath, [join(root, "apps/cli/bin/vt.js"), ...args], {
    cwd: out,
    stdio: "inherit",
  });

cli("generate", "adapter", join(pkg, "src"));
const target = "wasm32-unknown-unknown";
execFileSync("cargo", ["build", "--release", "--locked", "--target", target], {
  cwd: join(pkg, "host/native"),
  stdio: "inherit",
});
cli(
  "build",
  "adapter",
  join(pkg, "host/native/target", target, "release/voyd_bench_values.wasm"),
  "--out",
  join(pkg, "values.wasm"),
);
cli("build", "main.voyd", "-o", ...flags, "--out", "app.wasm");
// Isolate the Node startup cost for packages that ship only the component.
// Keep the same program, component bytes and other granted interfaces.
const generated = join(out, "generated");
const minimal = join(generated, "node_modules/values");
mkdirSync(minimal, { recursive: true });
const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
delete manifest.voyd.adapter.bindings;
writeFileSync(join(minimal, "package.json"), JSON.stringify(manifest));
cpSync(join(pkg, "values.wasm"), join(minimal, "values.wasm"));
cpSync(join(out, "app.wasm"), join(generated, "app.wasm"));
const include = ["bench:portable/values@1", "voyd:markdown/renderer@2"].flatMap(
  (id) => ["--include-adapter", id],
);
for (const mode of ["aot", "jit"])
  cli(
    "build",
    "main.voyd",
    "-o",
    ...flags,
    "--out",
    mode,
    "--target",
    "native",
    ...include,
    ...(mode === "aot" ? ["--aot"] : []),
  );
