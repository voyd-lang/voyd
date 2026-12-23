import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { loadNodeSources } from "../node-sources.js";
import { loadMemorySources } from "../sources.js";

it("normalizes virtual paths and applies options consistently in Node and the browser", () => {
  const options = {
    source: "",
    files: { "nested\\main": "shadowed", "other.voyd": "dependency" },
    entryPath: "nested/main",
    optimizationLevel: "none" as const,
    optimize: true,
  };
  for (const load of [loadMemorySources, loadNodeSources]) {
    const input = load(options);
    expect(input.entryPath).toBe(`${input.sourceRoot}/nested/main.voyd`);
    expect(input.source).toBe("");
    expect(input.readFile!(input.entryPath)).toBe("");
    expect(input.readFile!(`${input.sourceRoot}/other.voyd`)).toBe(
      "dependency",
    );
    expect(input.optimize).toBe(false);
    expect(() => load({ ...options, roots: { std: "/foreign" } })).toThrow(
      /trusted/,
    );
  }
});

it("locates the source root for an absolute virtual entry nested under src", () => {
  const entryPath = "/workspace/src/tools/main.voyd";
  const files = { "tools/main.voyd": "entry", "helper.voyd": "helper" };
  const input = loadMemorySources({ entryPath, files });
  expect(input.sourceRoot).toBe("/workspace/src");
  expect(input.source).toBe("entry");
  expect(input.readFile!("/workspace/src/helper.voyd")).toBe("helper");
});

it("isolates in-memory source from files and installed packages until the caller grants access", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-sources-"));
  const src = path.join(root, "src");
  const sibling = path.join(src, "extra.voyd").replaceAll("\\", "/");
  const pkg = path.join(root, "node_modules", "extra", "src");
  try {
    await mkdir(src, { recursive: true });
    await mkdir(pkg, { recursive: true });
    await writeFile(sibling, "pub let value = 1");
    await writeFile(path.join(pkg, "pkg.voyd"), "pub let value = 2");
    const options = { source: "", entryPath: path.join(src, "main.voyd") };
    const isolated = loadNodeSources(options);
    expect(isolated.readFile!(sibling)).toBeUndefined();
    expect(isolated.resolvePackage!("extra")).toBeUndefined();
    const granted = loadNodeSources({
      ...options,
      pkgDirs: ["../node_modules"],
    });
    expect(granted.readFile!(sibling)).toBeUndefined();
    expect(
      granted.readFile!(`${granted.resolvePackage!("extra")}/pkg.voyd`),
    ).toBe("pub let value = 2");
    const overlay = loadNodeSources({ ...options, roots: { src } });
    expect(overlay.readFile!(sibling)).toBe("pub let value = 1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
