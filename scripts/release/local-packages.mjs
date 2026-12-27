import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants, cpSync, existsSync, lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkPlatform } from "npm-install-checks";
import { validateArchive } from "./archive.mjs";
import { readJson, writeJson, releaseTargets, repoRoot } from "./manifest.mjs";

export function installArchives(root, products) {
  // Use the exact third-party packages installed by npm ci. --install-links
  // copies them into this project, so no imports use workspace symlinks or
  // rely on registry metadata being available in the user's npm cache.
  const names = new Set(products);
  const workspaces = [];
  const dependencies = {};
  const modules = join(repoRoot, "node_modules");
  const visited = new Set();
  const collect = (location, parents = []) => {
    if (visited.has(location)) return [];
    visited.add(location);
    const pkg = readJson(join(location, "package.json"));
    const local = [join(location, "node_modules"), ...parents];
    const nested = [];
    for (const dep of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
    })) {
      const index = local.findIndex((dir) =>
        existsSync(join(dir, dep, "package.json")),
      );
      const manifest = join(local[index] ?? modules, dep, "package.json");
      if (
        !includeDependency({
          parent: pkg,
          name: dep,
          manifest: existsSync(manifest) ? readJson(manifest) : undefined,
        })
      )
        continue;
      if (index >= 0) {
        nested.push(dep);
        collect(join(local[index], dep), local.slice(index));
      } else names.add(dep);
    }
    return nested;
  };
  for (const name of names) {
    const location = join(modules, name);
    const nested = collect(location);
    if (Object.hasOwn(releaseTargets, name)) workspaces.push(name);
    else
      dependencies[name] = nested.length
        ? bundleNested(root, name, nested)
        : pathToFileURL(location).href;
  }
  const archives = JSON.parse(
    offlineNpm(root, repoRoot, [
      "pack",
      "--pack-destination",
      root,
      "--json",
      ...workspaces.flatMap((name) => ["--workspace", name]),
    ]),
  );
  assert.equal(archives.length, workspaces.length);
  for (const archive of archives) {
    validateArchive(archive);
    dependencies[archive.name] = `file:./${archive.filename}`;
  }
  writeJson(join(root, "package.json"), {
    name: "voyd-distribution-consumer",
    private: true,
    type: "module",
    dependencies,
  });
  offlineNpm(root, root, [
    "install",
    "--install-links",
    "--no-audit",
    "--no-fund",
  ]);
  for (const name of names) {
    assert(
      lstatSync(join(root, "node_modules", name)).isDirectory(),
      `Linked dependency ${name}`,
    );
  }
  console.log(
    `Installed ${archives.length} Voyd tarballs in an isolated consumer.`,
  );
}

// npm ci can leave both glibc and musl binaries on disk. Check the installed
// manifest before promoting an optional package to a required file: dependency
// or bundling it inside a nested archive.
export function includeDependency({ parent, name, manifest, environment }) {
  const optional = Object.hasOwn(parent.optionalDependencies ?? {}, name);
  if (!manifest) {
    if (optional) return false;
    throw new Error(
      "Missing installed dependency " + name + " for " + parent.name,
    );
  }
  try {
    checkPlatform(manifest, false, environment);
    return true;
  } catch (error) {
    if (optional && error.code === "EBADPLATFORM") return false;
    throw error;
  }
}

// A file: directory installation omits nested node_modules. Pack a private
// copy from its own directory so npm retains the locked, non-hoisted versions
// (e.g. Jco and the compiler require different releases of Binaryen).
function bundleNested(root, name, nested) {
  const copy = join(root, "vendor", name);
  cpSync(join(repoRoot, "node_modules", name), copy, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (file) => basename(file) !== ".bin",
  });
  const manifest = join(copy, "package.json");
  writeJson(manifest, { ...readJson(manifest), bundleDependencies: nested });
  const [archive] = JSON.parse(
    offlineNpm(root, copy, ["pack", "--json", "--pack-destination", root]),
  );
  for (const dep of nested)
    assert(
      archive.bundled.includes(dep),
      "Missing bundled dependency " + dep + " for " + name,
    );
  return `file:./${archive.filename}`;
}

export function offlineNpm(root, cwd, args) {
  const cli = process.env.npm_execpath;
  return execFileSync(
    cli ? process.execPath : "npm",
    [
      ...(cli ? [cli] : []),
      ...args,
      "--offline",
      "--ignore-scripts",
      "--cache",
      join(root, ".cache"),
    ],
    { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
}
