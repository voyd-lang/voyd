import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  createSdk,
  findVoydPackageAdapterSpecifiers,
  findVoydNativePackageProviders,
  loadVoydPackageAdapters,
} from "@voyd-lang/sdk";
import { defineVoydPackageAdapter } from "@voyd-lang/sdk/js-host";

const math = "example:math/number@1";
const text = "example:text/greeting@1";

const provide = async (root: string, name: string, interfaces: string[]) => {
  const directory = path.join(root, "node_modules", name);
  await mkdir(directory, { recursive: true });
  const adapter = {
    abi: 1,
    interfaces,
    browser: "./browser.js",
    node: "./host.js",
  };
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name, type: "module", voyd: { adapter } }),
  );
  return directory;
};

it("discovers metadata without loading package code and imports only on explicit grant", async () => {
  const startDir = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-provider-"));
  try {
    const dir = await provide(startDir, "@sample/ops", [math, text]);
    const options = { startDir, interfaceIds: [math] };
    // No JS module exists yet. Discovery must still work.
    await expect(findVoydPackageAdapterSpecifiers(options)).resolves.toEqual([
      "@sample/ops/browser.js",
    ]);
    await expect(
      loadVoydPackageAdapters({ startDir, interfaceIds: [] }),
    ).resolves.toEqual([]);
    const provider = defineVoydPackageAdapter(
      {
        abiVersion: 1,
        packageName: "@sample/ops",
        functions: [math, text].map((interfaceId) => ({
          interfaceId,
          functionName: "answer",
          kind: "sync",
          capabilities: [],
          params: [],
          result: { kind: "i32" },
        })),
      },
      { [math]: { answer: () => 42 }, [text]: { answer: () => 7 } },
    );
    await writeFile(
      path.join(dir, "host.js"),
      `
      export default {
        kind: "voyd-package-adapter",
        contract: ${JSON.stringify(provider.contract)},
        implementation: { "${math}": { answer: () => 42 }, "${text}": { answer: () => 7 } },
      }
    `,
    );
    const result = await createSdk().compile({
      source: `@external(id: "${math}")
fn answer() -> i32
pub fn main() -> i32 = answer()`,
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    const native = () =>
      findVoydNativePackageProviders({
        startDir,
        interfaceIds: [math, text],
        wasm: result.wasm,
      });
    await expect(native()).rejects.toThrow(/no native or portable adapter/);
    const adapters = await loadVoydPackageAdapters({
      startDir,
      interfaceIds: [math, text],
      wasm: result.wasm,
    });
    expect(adapters).toHaveLength(1);
    expect(Object.keys(adapters[0]!.implementation)).toEqual([math]);
    await expect(result.run({ entryName: "main", adapters })).resolves.toBe(42);
    const advertise = (native?: string) =>
      writeFile(
        path.join(dir, "package.json"),
        JSON.stringify({
          voyd: {
            adapter: {
              abi: 1,
              interfaces: [math, text],
              native,
              portable: "./adapter.wasm",
            },
          },
        }),
      );
    await advertise("./../Cargo.toml");
    await expect(native()).rejects.toThrow(/Invalid native adapter path/);
    await advertise("./Cargo.toml");
    await writeFile(path.join(dir, "Cargo.toml"), "");
    await expect(native()).resolves.toMatchObject([
      { kind: "native", interfaces: [math] },
    ]);
    await advertise();
    await writeFile(path.join(dir, "adapter.wasm"), "");
    await expect(native()).resolves.toMatchObject([
      { kind: "portable", interfaces: [math] },
    ]);
  } finally {
    await rm(startDir, { recursive: true, force: true });
  }
});

it("respects installed package shadowing and rejects ambiguous providers", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voyd-sdk-shadow-"));
  const startDir = path.join(root, "nested");
  const find = () =>
    findVoydPackageAdapterSpecifiers({ startDir, interfaceIds: [math] });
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
