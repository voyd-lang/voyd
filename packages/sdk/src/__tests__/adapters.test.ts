import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createSdk,
  grant,
  defineOperation,
  defineExternal,
  defineCapability,
  UnhandledCapabilityError,
  type CompileSuccessResult,
  type VoydPackageAdapter,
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

it("keeps the public external contract when an overload prevents a Wasm export", async () => {
  const result = await createSdk().compile({
    entryPath: "/src/pkg.voyd",
    source: `#!no_prelude
@voyd::external(id: "${math}")
pub fn convert(n: i32) -> i32
pub fn convert(n: i64) -> i64 = n
@external(id: "${math}")
fn unused(n: i32) -> i32`,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.external.declarations).toEqual([
    {
      interfaceId: math,
      functionName: "convert",
      kind: "sync",
      capabilities: [],
      params: [{ kind: "i32" }],
      result: { kind: "i32" },
    },
  ]);
  expect(result.external.functions).toEqual(result.external.declarations);
  expect(result.artifact.exports).not.toHaveProperty("convert");
  expect(WebAssembly.Module.exports(result.module)).not.toContainEqual({
    name: "convert",
    kind: "function",
  });
});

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
    await expect(
      result.run({
        entryName: "main",
        grants: [...adapters.map((provider) => grant.adapter(provider))],
      }),
    ).resolves.toBe(42);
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

// No database is opened. The provider records precisely which functions
// and delegated operations crossed the host boundary.
describe("per-function adapter grants", () => {
  const sdk = createSdk();
  const id = "demo:postgres/db@1";
  let program: CompileSuccessResult;
  let provider: VoydPackageAdapter;
  let portable: VoydPackageAdapter;
  let retained: () => unknown;
  const calls: string[] = [];
  beforeAll(async () => {
    const result = await sdk.compile({
      source: `@capability(id:"demo.db.read")
pub trait Read
  fn fetch(self, key: String) -> String
@capability(id:"demo.db.write")
pub trait Write
@external(id:"${id}")
pub fn lookup(key: String): Read -> String
@external(id:"${id}")
pub fn query(key: String): Read -> String
@external(id:"${id}")
pub fn put(key: String): Write -> String
@external(id:"${id}")
pub fn echo(key: String) -> String
pub fn direct(key: String): Read -> String
  Read::fetch(key)`,
    });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    program = result;
    const contract = {
      abiVersion: 1 as const,
      packageName: "demo",
      functions: program.external.functions,
    };
    const log = (name: string) => (key: string) => {
      calls.push(name);
      return key;
    };
    const methods = {
      echo: log("echo"),
      lookup: log("lookup"),
      query: log("query"),
      put: log("put"),
    };
    provider = defineVoydPackageAdapter(contract, { [id]: methods });
    async function perform(
      this: {
        signal?: AbortSignal;
        perform?: (index: number, args: unknown[]) => unknown;
      },
      key: string,
    ) {
      retained = () => this.perform!(0, [key]);
      return retained();
    }
    const component = defineVoydPackageAdapter(contract, {
      [id]: { ...methods, lookup: perform, query: perform },
    });
    portable = { ...component, transport: "component" };
  });

  it("allows only pure functions by default and checks explicit function and capability selections", async () => {
    calls.length = 0;
    const echo = { entryName: "echo", args: ["x"] };
    const lookup = { entryName: "lookup", args: ["x"] };
    const pure = sdk.sandbox({ grants: [grant.adapter(provider)] });
    await expect(program.run(echo)).rejects.toBeInstanceOf(
      UnhandledCapabilityError,
    );
    await expect(pure.run(program, echo)).resolves.toBe("x");
    await expect(pure.run(program, lookup)).rejects.toBeInstanceOf(
      UnhandledCapabilityError,
    );
    const read = defineCapability("demo.db.read", {});
    const selector = defineExternal(
      program.external.functions.find((fn) => fn.functionName === "lookup")!,
    );
    expect(() => grant.external(selector, provider)).toThrow(
      /Missing capability demo.db.read/,
    );
    expect(() => grant.adapter(provider, { functions: ["absent"] })).toThrow(
      /exactly one/,
    );
    expect(() =>
      grant.adapter(provider, {
        // @ts-expect-error A misspelled selection must not grant all pure methods.
        function: ["lookup"],
      }),
    ).toThrow(/Unknown adapter option/);
    expect(() =>
      grant.adapter(provider, {
        functions: ["lookup", "put"],
        capabilities: [read],
      }),
    ).toThrow(/demo.db.write/);
    const grantRead = selector(provider, { capabilities: [read] });
    expect(() => sdk.sandbox({ grants: [grantRead, grantRead] })).toThrow(
      /Duplicate external/,
    );
    const sandbox = sdk.sandbox({ grants: [grantRead] });
    expect((await sandbox.inspect(program, lookup)).missing).toEqual([]);
    await expect(sandbox.run(program, lookup)).resolves.toBe("x");
    for (const entryName of ["query", "put", "echo", "direct"]) {
      await expect(
        sandbox.run(program, { entryName, args: ["no"] }),
      ).rejects.toBeInstanceOf(UnhandledCapabilityError);
    }
    expect(calls).toEqual(["echo", "lookup"]);
    expect(() =>
      grant.external(
        { ...selector.contract, result: { kind: "i32" } },
        provider,
        { capabilities: [read] },
      ),
    ).toThrow(/contract mismatch/);
    const write = grant.capability(defineCapability("demo.db.write", {}));
    const put = grant.adapter(provider, {
      functions: [id + "::put"],
      grants: [write],
    });
    await expect(
      program.run({ entryName: "put", args: ["x"], grants: [put] }),
    ).resolves.toBe("x");
  });

  it.each([undefined, "worker"] as const)(
    "keeps delegated handlers scoped to a single portable function (isolation=%s)",
    async (isolation) => {
      const contract = program.capabilities.find((c) => c.name === "Read")!
        .operations[0]!.contract;
      const fetch = defineOperation<[string], string>(contract);
      const direct = fetch((key) => "program:" + key);
      const delegated = fetch((key) => "adapter:" + key);
      expect(() =>
        grant.external("lookup", provider, { grants: [delegated] }),
      ).toThrow(/Missing capability/);
      const sandbox = sdk.sandbox({
        isolation,
        grants: [
          direct,
          grant.external("lookup", portable, { grants: [delegated] }),
          grant.external("query", portable, { capabilities: ["demo.db.read"] }),
        ],
      });
      const call = (entryName: string) =>
        sandbox.run(program, { entryName, args: ["test"] });
      expect(
        (await sandbox.inspect(program, { entryName: "query" })).missing,
      ).toEqual([
        {
          kind: "operation",
          id: "demo.db.read.fetch",
          via: id + "::query",
          reason: "missing",
        },
      ]);
      await expect(call("direct")).resolves.toBe("program:test");
      await expect(call("lookup")).resolves.toBe("adapter:test");
      expect(() => retained()).toThrow(/Inactive adapter operation/);
      await expect(call("query")).rejects.toBeInstanceOf(
        UnhandledCapabilityError,
      );
      const only = sdk.sandbox({
        isolation,
        grants: [grant.external("lookup", portable, { grants: [delegated] })],
      });
      await expect(
        only.run(program, { entryName: "direct", args: ["test"] }),
      ).rejects.toBeInstanceOf(UnhandledCapabilityError);
    },
  );

  it("round trips large synchronous replies in a worker and honors scoped platform calls", async () => {
    const value = "~b" + "é".repeat(40000);
    const sandbox = sdk.sandbox({
      limits: { timeoutMs: 5000 },
      grants: [
        grant.adapter(provider, {
          functions: ["echo", "lookup"],
          capabilities: ["demo.db.read"],
        }),
      ],
    });
    await expect(
      sandbox.run(program, { entryName: "echo", args: [value] }),
    ).resolves.toBe(value);
    await expect(
      sandbox.run(program, { entryName: "lookup", args: ["x"] }),
    ).resolves.toBe("x");
    await expect(
      sandbox.run(program, { entryName: "put", args: ["x"] }),
    ).rejects.toBeInstanceOf(UnhandledCapabilityError);
  });
});
