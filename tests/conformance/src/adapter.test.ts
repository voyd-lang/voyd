import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

it("uses an external adapter without loading the repository SDK", async () => {
  vi.stubEnv(
    "VOYD_CONFORMANCE_ADAPTER",
    fileURLToPath(
      new URL("./fixtures/external-compiler-adapter.mjs", import.meta.url),
    ),
  );
  vi.resetModules();
  vi.doMock("@voyd-lang/sdk", () => {
    throw new Error("external adapter unexpectedly loaded the SDK");
  });

  try {
    const { loadCompilerAdapter } = await import("./load-compiler-adapter.js");
    const adapter = await loadCompilerAdapter();
    expect(
      await adapter.compile({ entryPath: "sample.voyd", optimize: true }),
    ).toEqual({
      success: false,
      diagnostics: [{ code: "fixture", message: "optimized sample.voyd" }],
    });
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock("@voyd-lang/sdk");
    vi.resetModules();
  }
});

if (!process.env.VOYD_CONFORMANCE_ADAPTER) {
  it("keeps Wasm traps distinct from language panics and adapter errors", async () => {
    const { normalizeRuntimeTrap } =
      await import("./current-compiler-adapter.js");
    const { VoydPanic } = await import("@voyd-lang/sdk");
    const span = { file: "math.voyd", start: 12, end: 17 };
    expect(normalizeRuntimeTrap(new VoydPanic("overflow", span))).toEqual({
      name: "VoydPanic",
      message: "overflow",
      span,
    });
    expect(
      normalizeRuntimeTrap(new WebAssembly.RuntimeError("unreachable")),
    ).toEqual({
      name: "RuntimeError",
      message: "unreachable",
    });
    const failure = Object.assign(new Error("adapter failure"), {
      name: "VoydPanic",
    });
    expect(() => normalizeRuntimeTrap(failure)).toThrow("adapter failure");
  });
}
