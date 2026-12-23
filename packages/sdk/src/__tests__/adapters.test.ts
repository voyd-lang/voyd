import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { findVoydPackageAdapterSpecifiers, loadVoydPackageAdapters } from "../package-adapters.js";

const math = "example:math/number@1";
const text = "example:text/greeting@1";

const provide = async (
  root: string,
  name: string,
  interfaces: string[],
) => {
  const directory = path.join(root, "node_modules", name);
  await mkdir(directory, { recursive: true });
  const adapter = { abi: 1, interfaces, browser: "./browser.js", node: "./host.js" };
  await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, type: "module", voyd: { adapter } }));
  return directory;
};

it("discovers metadata without loading package code and imports only on explicit grant", async () => {
  const startDir = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-provider-"));
  try {
    const dir = await provide(startDir, "@sample/ops", [math, text]);
    const options = { startDir, interfaceIds: [math] };
    // No JS module exists yet. Discovery must still work.
    await expect(findVoydPackageAdapterSpecifiers(options)).resolves.toEqual(["@sample/ops/browser.js"]);
    await expect(loadVoydPackageAdapters({ startDir, interfaceIds: [] })).resolves.toEqual([]);
    await writeFile(path.join(dir, "host.js"), `
      const ids = ${JSON.stringify([math, text])};
      export default {
        kind: "voyd-package-adapter",
        contract: {
          abiVersion: 1,
          packageName: "@sample/ops",
          functions: ids.map(interfaceId => ({
            interfaceId, functionName: "answer", kind: "sync", params: [], result: { kind: "i32" },
          })),
        },
        implementation: Object.fromEntries(ids.map(id => [id, { answer: () => 42 }])),
      }
    `);
    const adapters = await loadVoydPackageAdapters(options);
    expect(adapters).toHaveLength(1);
    expect(Object.keys(adapters[0]!.implementation)).toEqual([math]);
    expect(adapters[0]!.implementation[math]!.answer!()).toBe(42);
  } finally {
    await rm(startDir, { recursive: true, force: true });
  }
});

it("respects installed package shadowing and rejects ambiguous providers", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-shadow-"));
  const startDir = path.join(root, "nested");
  const find = () => findVoydPackageAdapterSpecifiers({ startDir, interfaceIds: [math] });
  try {
    await provide(root, "ops", [math]);
    await provide(startDir, "ops", [text]);
    await expect(find()).rejects.toThrow(/Missing installed/);
    await provide(startDir, "numbers", [math]);
    await provide(root, "other", [math]);
    await expect(find()).rejects.toThrow(/Multiple installed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
