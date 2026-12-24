import { describe, expect, it } from "vitest";
import {
  defineVoydPackageAdapter,
  type VoydExternalFunctionContract,
} from "@voyd-lang/package-adapter";
import { renderBindings, renderRegistry } from "../bindings/typescript.js";
import { renderWit } from "@voyd-lang/sdk/component";
import { renderRust } from "../bindings/rust.js";

const fn: VoydExternalFunctionContract = {
  interfaceId: "demo:posts/api@2",
  functionName: "load_posts",
  kind: "async",
  capabilities: ["demo.posts.read"],
  operations: [
    {
      id: "demo.posts.by_id",
      effect: "demo.posts.read",
      params: [{ kind: "i64" }],
      result: { kind: "bytes" },
    },
  ],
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
    const files = await renderRust(adapter.contract);
    expect(files["voyd_portable.rs"]).toContain(
      "async fn demo_posts_by_id(arg0: i64) -> anyhow::Result<Vec<u8>>",
    );
    const rust = files["voyd_adapter.rs"];
    expect(rust).toContain(
      "async fn load_posts(&self, arg0: i64) -> Result<LoadPostsResult>",
    );
    expect(rust).toContain("Found { data: Option<Vec<u8>> }");
    const wire = files["voyd_wire.rs"];
    expect(wire).toContain(
      'out.insert("$variant".into(), Value::from("Missing"))',
    );
    expect(wire).toContain("bindings.asynchronous.push");
  });

  it("describes nested values in WIT, normalizes names and rejects collisions", () => {
    const wit = renderWit([fn])["interface.wit"];
    expect(wit).toContain("package demo:posts@2.0.0;");
    expect(wit).toContain("data: option<list<u8>>");
    expect(wit).toContain('/// Requires "demo.posts.read".');
    expect(wit).toContain(
      "load-posts: func(arg0: s64) -> result<step0, string>",
    );
    expect(wit).toContain("op0(tuple<s64>)");
    expect(wit).toContain("variant reply0 { op0(list<u8>) }");
    expect(wit).toContain("resume-load-posts: func(answer: reply0)");
    expect(wit).not.toContain("async func");
    expect(() => renderWit([fn, { ...fn, functionName: "loadPosts" }])).toThrow(
      /collision/i,
    );
  });

  it("emits a registry that grants only the selected interfaces", () => {
    const source = renderRegistry([
      { specifier: "@demo/posts/adapter", interfaces: [fn.interfaceId] },
      {
        bindings: "./registry.1.mjs",
        wasm: "AGFzbQEAAAA=",
        interfaces: ["demo:math/eval@1"],
      },
    ]);
    expect(source).toContain('import adapter0 from "@demo/posts/adapter"');
    expect(source).toContain('["demo:posts/api@2"]');
    expect(source).toContain("restrictVoydPackageAdapter(adapter0,");
    expect(source).toContain(
      "createPortableVoydPackageAdapter(Uint8Array.from",
    );
    expect(source).toContain(
      'restrictVoydPackageAdapter(adapter1, ["demo:math/eval@1"])',
    );
  });
});
