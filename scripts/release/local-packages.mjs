import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { validateArchive } from "./archive.mjs";
import { readJson, writeJson, releaseTargets, repoRoot } from "./manifest.mjs";

export function installArchives(root, products) {
  // Use the exact third-party packages installed by npm ci. --install-links
  // copies them into this project, so no imports use workspace symlinks or
  // rely on registry metadata being available in the user's npm cache.
  const names = new Set(products);
  const workspaces = [];
  const dependencies = {};
  for (const name of names) {
    const location = join(repoRoot, "node_modules", name);
    const pkg = readJson(join(location, "package.json"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) names.add(dep);
    if (Object.hasOwn(releaseTargets, name)) workspaces.push(name);
    else dependencies[name] = pathToFileURL(location).href;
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
