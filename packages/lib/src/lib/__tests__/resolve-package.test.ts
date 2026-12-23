import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { it, expect } from "vitest";
import {
  createPackageResolver,
  createSourceReader,
  detectSrcRootForPath,
} from "../resolve-package.js";

it("locates the nearest src or the directory of a standalone script", () => {
  expect(detectSrcRootForPath("/workspace/src/a/src/b/main.voyd")).toBe(
    path.resolve("/workspace/src/a/src"),
  );
  expect(detectSrcRootForPath("/workspace/tools/demo.voyd")).toBe(
    path.resolve("/workspace/tools"),
  );
});

it("keeps module and directory names case-sensitive across filesystems", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-case-"));
  const directory = path.join(root, "semver");
  const read = createSourceReader(root);
  try {
    await mkdir(directory);
    const version = path.join(directory, "version.voyd");
    await writeFile(version, "pub object Version {}");
    expect(read(version)).toBe("pub object Version {}");
    expect(read(path.join(directory, "Version.voyd"))).toBeUndefined();
    expect(read(path.join(root, "Semver", "version.voyd"))).toBeUndefined();
    const later = path.join(directory, "pkg.voyd");
    await writeFile(later, "pub use self::version::Version");
    expect(createSourceReader(root)(later)).toBe(
      "pub use self::version::Version",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("prioritizes explicit roots and validates the published source entry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-packages-"));
  const sourceRoot = path.join(root, "src");
  const vendored = path.join(root, "vendor", "geometry");
  const installed = path.join(
    root,
    "node_modules",
    "@voyd-lang",
    "geometry",
    "src",
  );
  try {
    for (const source of [path.join(vendored, "lib"), installed]) {
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, "pkg.voyd"), "");
    }
    const manifest = path.join(vendored, "package.json");
    await writeFile(
      manifest,
      JSON.stringify({ voyd: { source: "./lib/pkg.voyd" } }),
    );
    const explicit = createPackageResolver({
      sourceRoot,
      pkgDirs: ["../vendor"],
    });
    const normalized = (value: string) => value.replaceAll("\\", "/");
    expect(explicit("geometry")).toBe(normalized(path.join(vendored, "lib")));
    expect(explicit("Geometry")).toBeUndefined();
    expect(explicit("../geometry")).toBeUndefined();
    expect(createPackageResolver({ sourceRoot })("geometry")).toBe(
      normalized(installed),
    );
    expect(
      createPackageResolver({ sourceRoot, discover: false })("geometry"),
    ).toBeUndefined();
    await writeFile(
      manifest,
      JSON.stringify({ voyd: { source: "../other/pkg.voyd" } }),
    );
    expect(() => explicit("geometry")).toThrow(/inside the package/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rediscovers inherited package roots between builds and diagnoses malformed settings", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-resolution-"));
  const app = path.join(root, "consumer");
  const sourceRoot = path.join(app, "src");
  const settings = (dir: string, entry: unknown) =>
    writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ voyd: { packageDirectories: entry } }),
    );
  const build = () => createPackageResolver({ sourceRoot })("color");
  try {
    for (const directory of [root, app]) {
      await mkdir(path.join(directory, "deps/color"), { recursive: true });
      await writeFile(
        path.join(directory, "deps/color/pkg.voyd"),
        "pub let red = 1",
      );
    }
    await settings(root, ["./deps"]);
    expect(build()).toBe(path.join(root, "deps/color").replaceAll("\\", "/"));
    await settings(app, ["./deps"]);
    expect(build()).toBe(path.join(app, "deps/color").replaceAll("\\", "/"));
    await settings(app, [" "]);
    expect(build).toThrow(/voyd\.packageDirectories.*non-empty/);
    await writeFile(path.join(app, "package.json"), "{");
    expect(build).toThrow(/Cannot read .*package.json/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
