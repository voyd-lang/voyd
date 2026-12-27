import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { voydTargets } from "./compiler.mjs";

export const root = resolve(import.meta.dirname, "..");
const bin = join(root, "build");
const repo = resolve(root, "../..");

export function revision(cwd = root) {
  try {
    const git = (...args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    return (
      git("rev-parse", "HEAD") + (git("status", "--porcelain") ? "-dirty" : "")
    );
  } catch {
    return null;
  }
}

export const builders = { voyd, javascript, rust, swift, java, go };

export function build(name, workload = "server", optimized = true) {
  mkdirSync(bin, { recursive: true });
  try {
    const [version, command, ...args] = voydTargets.includes(name)
      ? voyd(name)
      : builders[name](workload, optimized);
    return { name, version, command, args };
  } catch (cause) {
    throw new Error(
      `Could not build ${name}. See apps/benchmarks/README.md for toolchains or select --languages.`,
      { cause },
    );
  }
}

function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function version(command, args = ["--version"]) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8" }).split(
    "\n",
  )[0];
}

function voyd(name) {
  run(process.execPath, ["scripts/bundle-sources.mjs"], repo);
  run(
    join(repo, "node_modules/.bin/turbo"),
    ["run", "build", "--filter=@voyd-lang/sdk...", "--output-logs=errors-only"],
    repo,
  );
  return [...nodeTarget("voyd/main.mjs"), name];
}

function javascript() {
  return nodeTarget("javascript/main.mjs");
}

function nodeTarget(entry) {
  return [
    `Node ${process.version}, V8 ${process.versions.v8}`,
    process.execPath,
    entry,
  ];
}

function rust(workload, optimized) {
  run("cargo", [
    "build",
    ...(optimized ? ["--release"] : []),
    "--bin",
    workload,
    "--locked",
    "--manifest-path",
    "rust/Cargo.toml",
    "--target-dir",
    "build/rust",
  ]);
  return [
    version("rustc"),
    join(bin, "rust", optimized ? "release" : "debug", workload),
  ];
}

function swift(workload, optimized) {
  const mode = optimized ? "release" : "debug";
  const product = workload === "server" ? "BenchServer" : "BenchRay";
  run(
    "swift",
    [
      "build",
      "-c",
      mode,
      "--product",
      product,
      "--disable-automatic-resolution",
      "--scratch-path",
      "../build/swift",
    ],
    join(root, "swift"),
  );
  const built = join(bin, "swift", mode, product);
  const output = join(bin, product + "-" + mode);
  if (process.platform === "darwin") {
    run("strip", ["-S", "-x", "-o", output, built]);
    run("codesign", ["--force", "--sign", "-", output]);
  } else {
    run("strip", ["--strip-unneeded", "-o", output, built]);
  }
  return [version("swift"), output];
}

function java(workload, optimized) {
  const home =
    process.env.JAVA_HOME ??
    (process.platform === "darwin"
      ? ["/opt/homebrew/opt/openjdk@21", "/usr/local/opt/openjdk@21"].find(
          (path) => existsSync(join(path, "bin/javac")),
        )
      : undefined);
  const tool = (name) => (home ? join(home, "bin", name) : name);
  const app = { server: "Server", ray: "Ray", selfhost: "MiniCompiler" }[
    workload
  ];
  if (!app) throw Error("Unknown Java workload " + workload);
  const classes = mkdtempSync(join(bin, "classes-"));
  const jar = join(bin, app + (optimized ? "-release.jar" : "-debug.jar"));
  try {
    run(tool("javac"), [
      optimized ? "-g:none" : "-g",
      "-d",
      classes,
      "java/" + app + ".java",
    ]);
    run(tool("jar"), [
      "--create",
      "--file",
      jar,
      "--no-compress",
      "--date=2020-01-01T00:00:00Z",
      "--main-class",
      app,
      "-C",
      classes,
      ".",
    ]);
  } finally {
    rmSync(classes, { recursive: true, force: true });
  }
  return [
    version(tool("java")),
    tool("java"),
    ...(workload === "server" ? ["-Dsun.net.httpserver.nodelay=true"] : []),
    "-jar",
    jar,
  ];
}

function go(workload, optimized) {
  const output = goBinary(workload, optimized);
  run(
    "go",
    [
      "build",
      "-trimpath",
      "-ldflags=-s -w",
      ...(optimized ? [] : ["-gcflags=all=-N -l"]),
      "-o",
      output,
      "./" + workload,
    ],
    join(root, "go"),
  );
  return [version("go", ["version"]), output];
}

export function goBinary(workload, optimized = true) {
  return join(bin, "go-" + workload + (optimized ? "-release" : "-debug"));
}

export const goSchedulers = new Map([
  ["go", 1],
  ["go-2", 2],
  ["go-4", 4],
  ["go-8", 8],
  ["go-16", 16],
  ["go-default", undefined],
]);

export function runtime(name) {
  if (!goSchedulers.has(name)) return { cwd: root, env: process.env };
  const env = { ...process.env };
  const parallelism = goSchedulers.get(name);
  if (parallelism) env.GOMAXPROCS = String(parallelism);
  else delete env.GOMAXPROCS;
  return { cwd: root, env };
}
