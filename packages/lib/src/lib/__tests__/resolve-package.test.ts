import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { it, expect } from "vitest";
import { createPackageResolver, detectSrcRootForPath } from "../resolve-package.js";

it("locates the nearest src or the directory of a standalone script", () => {
  expect(detectSrcRootForPath("/workspace/src/a/src/b/main.voyd")).toBe(path.resolve("/workspace/src/a/src"));
  expect(detectSrcRootForPath("/workspace/tools/demo.voyd")).toBe(path.resolve("/workspace/tools"));
});

it("prioritizes explicit roots and validates the published source entry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-packages-"));
  const sourceRoot = path.join(root, "src");
  const vendored = path.join(root, "vendor", "geometry");
  const installed = path.join(root, "node_modules", "@voyd-lang", "geometry", "src");
  try {
    for (const source of [path.join(vendored, "lib"), installed]) {
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, "pkg.voyd"), "");
    }
    const manifest = path.join(vendored, "package.json");
    await writeFile(manifest, JSON.stringify({ voyd: { source: "./lib/pkg.voyd" } }));
    const explicit = createPackageResolver({ sourceRoot, pkgDirs: ["../vendor"] });
    const normalized = (value: string) => value.replaceAll("\\", "/");
    expect(explicit("geometry")).toBe(normalized(path.join(vendored, "lib")));
    expect(explicit("../geometry")).toBeUndefined();
    expect(createPackageResolver({ sourceRoot })("geometry")).toBe(normalized(installed));
    expect(createPackageResolver({ sourceRoot, discover: false })("geometry")).toBeUndefined();
    await writeFile(manifest, JSON.stringify({ voyd: { source: "../other/pkg.voyd" } }));
    expect(() => explicit("geometry")).toThrow(/inside the package/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
