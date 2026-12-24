import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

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

export function build(name) {
  mkdirSync(bin, { recursive: true });
  try {
    const [version, command, ...args] = builders[name]();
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

function voyd() {
  run(process.execPath, ["scripts/bundle-sources.mjs"], repo);
  run(
    join(repo, "node_modules/.bin/turbo"),
    ["run", "build", "--filter=@voyd-lang/sdk...", "--output-logs=errors-only"],
    repo,
  );
  return nodeTarget("voyd/main.mjs");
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

function rust() {
  run("cargo", [
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "rust/Cargo.toml",
    "--target-dir",
    "build/rust",
  ]);
  return [version("rustc"), join(bin, "rust/release/voyd-bench")];
}

function swift() {
  run(
    "swift",
    [
      "build",
      "-c",
      "release",
      "--disable-automatic-resolution",
      "--scratch-path",
      "../build/swift",
    ],
    join(root, "swift"),
  );
  return [version("swift"), join(bin, "swift/release/Bench")];
}

function java() {
  const home =
    process.env.JAVA_HOME ??
    (process.platform === "darwin"
      ? ["/opt/homebrew/opt/openjdk@21", "/usr/local/opt/openjdk@21"].find(
          (path) => existsSync(join(path, "bin/javac")),
        )
      : undefined);
  const tool = (name) => (home ? join(home, "bin", name) : name);
  mkdirSync(join(bin, "java"), { recursive: true });
  run(tool("javac"), [
    "-d",
    "build/java",
    "java/Bench.java",
    "java/Server.java",
    "java/Ray.java",
  ]);
  return [
    version(tool("java")),
    tool("java"),
    "-Dsun.net.httpserver.nodelay=true",
    "-cp",
    "build/java",
    "Bench",
  ];
}

function go() {
  run(
    "go",
    ["build", "-trimpath", "-o", join(bin, "go"), "."],
    join(root, "go"),
  );
  return [version("go", ["version"]), join(bin, "go")];
}

export function runtime(name) {
  return {
    cwd: root,
    env: name === "go" ? { ...process.env, GOMAXPROCS: "1" } : process.env,
  };
}
