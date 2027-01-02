import fs from "node:fs";
import { nativeFiles } from "../../apps/cli/bundle-native.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
export const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
export const writeJson = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

// package.json describes main, exports, types and bins. List only the
// additional files needed at runtime and source roots for detecting stale JS.
function npm(directory, settings = {}) {
  return {
    kind: "npm",
    cwd: directory,
    tsRoot: "src",
    required: [],
    ...settings,
  };
}

export const releaseTargets = {
  "@voyd-lang/std": npm("packages/std", { tsRoot: null, voyd: true }),
  "@voyd-lang/vx": npm("packages/vx", { tsRoot: null, voyd: true }),
  "@voyd-lang/web": npm("packages/web", { tsRoot: null, voyd: true }),
  "@voyd-lang/auth": npm("packages/auth", { tsRoot: null, voyd: true }),
  "@voyd-lang/package-adapter": npm("packages/package-adapter"),
  "@voyd-lang/markdown": npm("packages/markdown", {
    tsRoot: ".",
    voyd: true,
    required: [
      "host/generated/contract.json",
      "host/generated/contract.ts",
      "host/generated/grants.ts",
      "host/generated/interface.wit",
      "host/generated/voyd-adapter.ts",
      "host/generated/voyd_adapter.rs",
      "host/generated/voyd_wire.rs",
      "host/generated/voyd_portable.rs",
      "host/portable/renderer.wasm",
      "host/portable/renderer.wasm.mjs",
      "host/portable/node.js",
      "host/portable/browser.js",
      "host/portable/THIRD-PARTY.txt",
      "dist/host/generated/contract.js",
      "dist/host/generated/grants.js",
      "dist/host/generated/voyd-adapter.js",
    ],
  }),
  "@voyd-lang/vx-dom": npm("packages/vx-dom"),
  "@voyd-lang/lib": npm("packages/lib", { tsRoot: "src/lib" }),
  "@voyd-lang/js-host": npm("packages/js-host"),
  "@voyd-lang/sdk": npm("packages/sdk", {
    bundle: "dist/browser/",
    required: [
      "dist/vx-ssr.js",
      "dist/selfhost/build.json",
      "dist/selfhost/compiler.wasm",
      "dist/selfhost/analysis.wasm",
      "dist/selfhost/sources.json",
      "dist/selfhost/runtime.wasm",
      "dist/selfhost/runtime-instrumented.wasm",
    ],
  }),
  "@voyd-lang/storage-lmdb": npm("packages/storage-lmdb"),
  "@voyd-lang/language-server": npm("packages/language-server"),
  "@voyd-lang/reference": npm("packages/reference", {
    tsRoot: null,
    required: ["dist/index.d.ts"],
  }),
  "@voyd-lang/cli": npm("apps/cli", {
    copiedFiles: nativeFiles,
    required: [
      "bin/launch.js",
      "dist/cli.js",
      "dist/commands.js",
      "dist/filesystem-worker.js",
      "templates/vx-static/src/main.voyd",
      "templates/vx-static/src/journal.voyd",
      "templates/vx-static/src/lib/site.voyd",
      "templates/vx-ssr/src/server.voyd",
      "templates/vx-ssr/src/browser.voyd",
      "templates/vx-ssr/client/main.js",
      "dist/test.js",
    ],
  }),
  "voyd-vscode": { kind: "vscode", cwd: "apps/vscode" },
};
export const orderedTargetNames = Object.keys(releaseTargets);

export function getTarget(name) {
  if (!Object.hasOwn(releaseTargets, name)) {
    throw new Error("Unknown release target " + name);
  }
  return releaseTargets[name];
}

export const resolveTargetCwd = (name) =>
  path.join(repoRoot, getTarget(name).cwd);
export const readTargetPackageJson = (name) =>
  readJson(path.join(resolveTargetCwd(name), "package.json"));

export const listWorkspacePackageJsonPaths = () =>
  ["apps", "packages", "tests"].flatMap((base) =>
    fs
      .readdirSync(path.join(repoRoot, base), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => path.join(repoRoot, base, name, "package.json"))
      .filter((file) => fs.existsSync(file)),
  );

export function assertReleaseTargetCoverage() {
  const guard = "node ../../scripts/release/enforce-workspace-release.mjs";
  for (const file of listWorkspacePackageJsonPaths()) {
    const pkg = readJson(file);
    if (pkg.private) continue;
    const target = getTarget(pkg.name);
    if (
      target.kind !== "npm" ||
      resolveTargetCwd(pkg.name) !== path.dirname(file)
    ) {
      throw new Error("Incorrect release directory for " + pkg.name);
    }
    if (pkg.scripts?.prepublishOnly !== guard) {
      throw new Error("Missing workspace release guard for " + pkg.name);
    }
  }
  for (const name of orderedTargetNames) {
    const pkg = readTargetPackageJson(name);
    if (pkg.name !== name || (getTarget(name).kind === "npm" && pkg.private)) {
      throw new Error("Invalid release target " + name);
    }
    if (
      getTarget(name).kind === "npm" &&
      pkg.repository?.url !== "https://github.com/voyd-lang/voyd"
    ) {
      throw new Error("Incorrect repository metadata for " + name);
    }
  }
}

export const textOption = { type: "string" };
export const flag = { type: "boolean" };

export function parseReleaseArgs(argv, commandOptions = {}) {
  const options = {
    all: flag,
    target: { ...textOption, multiple: true },
    targets: { ...textOption, multiple: true },
    ...commandOptions,
  };
  const { values } = parseArgs({ args: argv, options });
  const requested = [...(values.target ?? []), ...(values.targets ?? [])];
  if (values.all && requested.length) {
    throw new Error("Choose --all or a list of targets.");
  }
  const names = requested.flatMap((list) =>
    list.split(",").map((name) => name.trim()),
  );
  if (!values.all && !names.length)
    throw new Error("Choose --all or --targets.");
  const targetNames = values.all ? orderedTargetNames : [...new Set(names)];
  targetNames.forEach(getTarget);
  assertReleaseTargetCoverage();
  return { ...values, targetNames };
}

export function sortNpmTargetsForPublish(targetNames) {
  const selected = new Set(
    targetNames.filter((name) => getTarget(name).kind === "npm"),
  );
  const visiting = new Set();
  const ordered = new Set();
  function visit(name) {
    if (!selected.has(name) || ordered.has(name)) return;
    if (visiting.has(name)) throw new Error("Dependency cycle at " + name);
    visiting.add(name);
    const pkg = readTargetPackageJson(name);
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      Object.keys(pkg[field] ?? {}).forEach(visit);
    }
    visiting.delete(name);
    ordered.add(name);
  }
  selected.forEach(visit);
  return [...ordered];
}
