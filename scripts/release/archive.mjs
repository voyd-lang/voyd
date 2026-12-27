import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getTarget,
  readTargetPackageJson,
  repoRoot,
  resolveTargetCwd,
  sortNpmTargetsForPublish,
} from "./manifest.mjs";

export function inspectDistributions(targetNames) {
  const npmNames = sortNpmTargetsForPublish(targetNames);
  const archives = npmNames.length ? packLists(npmNames) : [];
  for (const name of npmNames) {
    const archive = archives.find((file) => file.name === name);
    if (!archive) throw new Error("No package metadata for " + name);
    validateArchive(archive);
    console.log("Checked", archive.id, archive.files.length, "files");
  }
  if (targetNames.includes("voyd-vscode")) inspectExtension();
}

// Use the public authoring check against the packaged CLI. It also verifies
// the embedded contract of each portable provider without executing it.
export function checkAdapterBindings(targetNames) {
  const cli = path.join(resolveTargetCwd("@voyd-lang/cli"), "dist/cli.js");
  for (const name of targetNames) {
    const adapter = readTargetPackageJson(name).voyd?.adapter;
    if (!adapter) continue;
    const args = [
      cli,
      "generate",
      "adapter",
      "./src",
      "--out",
      "./host/generated",
      "--check",
    ];
    if (adapter.portable) args.push("--portable", adapter.portable);
    execFileSync(process.execPath, args, { cwd: resolveTargetCwd(name) });
    console.log("Checked", name, "generated adapter bindings");
  }
}

// Keep inspection offline and skip all lifecycle hooks. The cache holds
// temporary npm pack metadata only, outside the checkout.
function packLists(names) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "voyd-pack-"));
  try {
    const raw = execFileSync(
      "npm",
      [
        "pack",
        "--dry-run",
        "--json",
        "--ignore-scripts",
        "--offline",
        "--cache",
        cache,
        ...names.flatMap((name) => ["--workspace", name]),
      ],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    return JSON.parse(raw);
  } finally {
    fs.rmSync(cache, { force: true, recursive: true });
  }
}

export function validateArchive({ name, version, files }) {
  const pkg = readTargetPackageJson(name);
  if (pkg.version !== version)
    throw new Error("Incorrect package version for " + name);
  const target = getTarget(name);
  const cwd = resolveTargetCwd(name);
  const paths = new Set(files.map((file) => file.path));
  const copied = target.copiedFiles?.() ?? new Map();
  const required = new Set([
    ...copied.keys(),
    "package.json",
    ...target.required,
    ...entries(pkg),
  ]);
  if (target.voyd) {
    required.add("src/pkg.voyd");
    for (const file of fs.globSync("src/**/*.voyd", { cwd })) {
      if (!file.endsWith(".test.voyd"))
        required.add(file.replaceAll("\\", "/"));
    }
  }
  const missing = [...required].filter((file) => !paths.has(file));
  if (missing.length)
    throw new Error(`${name} is missing ${missing.join(", ")}`);

  for (const file of paths) {
    const source = file.startsWith("src/");
    if (
      (source && !(target.voyd && file.endsWith(".voyd"))) ||
      /(^|\/)(__tests__|spec|scripts|docs|node_modules)\//.test(file) ||
      /\.test\.(?:d\.ts|js|ts|voyd)(?:\.map)?$/.test(file) ||
      file.endsWith(".placeholder") ||
      (target.tsRoot === null && target.voyd && file.startsWith("dist/"))
    ) {
      throw new Error(`${name} includes repository-only file ${file}`);
    }
    if (copied.has(file)) {
      if (!fs.readFileSync(path.join(cwd, file)).equals(copied.get(file)))
        throw new Error(
          name + " contains stale output " + file + ". Rebuild before packing.",
        );
      continue;
    }
    if (
      !target.tsRoot ||
      (file.startsWith("dist/selfhost/") && target.required.includes(file)) ||
      !file.startsWith("dist/") ||
      (target.bundle && file.startsWith(target.bundle))
    )
      continue;
    const relative = file.slice(5).replace(/\.(?:js|d\.ts)(?:\.map)?$/, ".ts");
    if (!fs.existsSync(path.join(cwd, target.tsRoot, relative))) {
      throw new Error(
        `${name} contains stale output ${file}. Clean and rebuild before packing.`,
      );
    }
  }
}

// Wildcard export patterns are covered by the output/source check. Development
// conditions resolve to TypeScript only in the workspace.
function entries(pkg) {
  const collect = (definition) => {
    if (typeof definition === "string") {
      return definition.includes("*") ? [] : [definition.replace(/^\.\//, "")];
    }
    return Object.entries(definition ?? {}).flatMap(([key, value]) =>
      key === "voyd-source" ? [] : collect(value),
    );
  };
  return [pkg.main, pkg.types, pkg.bin, pkg.exports, pkg.voyd?.source].flatMap(
    collect,
  );
}

function inspectExtension() {
  const cwd = resolveTargetCwd("voyd-vscode");
  const file = path.join(cwd, "dist/voyd-vscode.vsix");
  if (!fs.existsSync(file)) {
    throw new Error(
      "Build the VSIX with npm run --workspace voyd-vscode package first.",
    );
  }
  const names = new Set(
    execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).split("\n"),
  );
  const manifest = JSON.parse(
    execFileSync("unzip", ["-p", file, "extension/package.json"], {
      encoding: "utf8",
    }),
  );
  const pkg = readTargetPackageJson("voyd-vscode");
  if (manifest.version !== pkg.version || manifest.name !== pkg.name) {
    throw new Error(
      "VSIX package identity differs from the workspace manifest.",
    );
  }
  for (const entry of [
    "dist/extension.js",
    "dist/server.js",
    "dist/selfhost/analysis.wasm",
    "dist/selfhost/build.json",
    "language-configuration.json",
    ...pkg.contributes.grammars.map((grammar) =>
      grammar.path.replace(/^\.\//, ""),
    ),
  ]) {
    if (!names.has("extension/" + entry))
      throw new Error("VSIX is missing " + entry);
  }
  console.log("Checked voyd-vscode@" + pkg.version);
}
