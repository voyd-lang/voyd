import { describe, expect, it } from "vitest";
import {
  defineVoydPackageAdapter,
  type VoydExternalFunctionContract,
} from "@voyd-lang/package-adapter";
import { renderBindings, renderRegistry } from "../bindings/typescript.js";
import { renderWit } from "../bindings/wit.js";
import { renderRust } from "../bindings/rust.js";

const fn: VoydExternalFunctionContract = {
  interfaceId: "demo:posts/api@2",
  functionName: "load_posts",
  kind: "async",
  capabilities: ["demo.posts.read"],
  params: [{ kind: "i64" }],
  result: {
    kind: "union",
    variants: [
      { name: "Missing", fields: [] },
      {
        name: "Found",
        fields: [{ name: "data", schema: { kind: "bytes" }, optional: true }],
      },
    ],
  },
};

describe("typed adapter generation", () => {
  it("retains the host discriminator, exact integer width and async result type", async () => {
    const adapter = defineVoydPackageAdapter(
      { abiVersion: 1, packageName: "demo", functions: [fn] },
      {
        [fn.interfaceId]: {
          [fn.functionName]: () => ({ $variant: "Missing" }),
        },
      },
    );
    const bindings = renderBindings(adapter.contract);
    expect(bindings["voyd-adapter.ts"]).toContain("arg0: bigint");
    expect(bindings["voyd-adapter.ts"]).toContain(
      '$variant: "Found"; "data"?: Uint8Array',
    );
    expect(bindings["voyd-adapter.ts"]).toContain("Promise<");
    expect(bindings["contract.ts"]).toContain(
      adapter.contract.interfaces[0]!.fingerprint,
    );
    expect(bindings["contract.ts"]).toContain('"demo.posts.read"');
    const rust = (await renderRust(adapter.contract))["voyd_adapter.rs"];
    expect(rust).toContain(
      "async fn load_posts(&self, arg0: i64) -> Result<LoadPostsResult>",
    );
    expect(rust).toContain("Found { data: Option<Vec<u8>> }");
    expect(rust).toContain(
      'out.insert("$variant".into(), Value::from("Missing"))',
    );
    expect(rust).toContain("bindings.asynchronous.push");
  });

  it("describes nested values in WIT, normalizes names and rejects collisions", () => {
    const wit = renderWit([fn])["interface.wit"];
    expect(wit).toContain("package demo:posts@2.0.0;");
    expect(wit).toContain("data: option<list<u8>>");
    expect(wit).toContain('/// Requires "demo.posts.read".');
    expect(wit).toContain("load-posts: async func(arg0: s64) ->");
    expect(() => renderWit([fn, { ...fn, functionName: "loadPosts" }])).toThrow(
      /collision/i,
    );
  });

  it("emits a registry that grants only the selected interfaces", () => {
    const source = renderRegistry(["@demo/posts/adapter"], [fn.interfaceId]);
    expect(source).toContain('import adapter0 from "@demo/posts/adapter"');
    expect(source).toContain('["demo:posts/api@2"]');
    expect(source).toContain("restrictVoydPackageAdapter(adapter0, grants)");
  });
});
