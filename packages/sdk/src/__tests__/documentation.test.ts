import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  generateDocumentation,
  renderDocumentationJson,
} from "@voyd-lang/sdk/doc-generation";

it("reports source resolution failures without publishing a partial module", async () => {
  const { diagnostics, model } = await generateDocumentation({
    entryPath: "missing.voyd",
    files: {},
    format: "json",
  });
  expect(diagnostics).toMatchObject([{ phase: "resolve", severity: "error" }]);
  expect(model.modules).toEqual([]);
});

// Keep the trusted-stage override on a different compiler build.
const compilerPath = fileURLToPath(
  new URL("../../../compiler/selfhost/seed/v1/compiler.wasm", import.meta.url),
);
it.each([undefined, compilerPath])(
  "documents only reachable exports and public signatures with compiler %s",
  async (compiler) => {
    const { content, model, diagnostics } = await generateDocumentation({
      entryPath: "pkg.voyd",
      namespace: "scoreboard",
      compiler,
      source: `//! Product API
pub use self::scores::{ Count as Score, advance }
pub union Event
  Added { points: i32, priv internal: String }
pub mod rules
  //! Scoring rules
  pub let bonus = 1
  impl String
    fn score(self) -> i32 = 0
    priv fn secret(self) -> i32 = 0
`,
      files: {
        "scores.voyd": `/// A **counter** with <script>untrusted()</script> text.
pub obj Count {
  /// Current score.
  value: i32
  priv internal: bool
}
impl Count
  fn doubled(self) -> i32 = 2
  priv fn secret(self) -> i32 = 17

trait Read
  fn get(self) -> i32
impl Read for Count
  pub fn get(self) -> i32 = self.value

pub fn advance(
  /// Current points.
  n: i32
) -> i32
  // Private implementation detail.
  n + 1

pub fn internal_use() -> i32 = 9`,
      },
    });
    expect(diagnostics).toEqual([]);
    expect(
      JSON.parse(renderDocumentationJson({ model })).modules,
    ).toMatchObject([
      { id: "scoreboard", documentation: "Product API" },
      { id: "scoreboard::rules", documentation: "Scoring rules" },
    ]);
    const api = model.modules[0]!.items;
    expect(api.find((item) => item.name === "Event")?.members).toMatchObject([
      { name: "Added", signature: "Added { points: i32, ... }" },
    ]);
    expect(api.find((item) => item.name === "Score")).toMatchObject({
      signature: "pub obj Score",
      members: [
        { name: "value", documentation: "Current score." },
        { name: "doubled" },
        { name: "get" },
      ],
    });
    expect(api.find((item) => item.name === "advance")?.parameterDocs).toEqual([
      { name: "n", documentation: "Current points." },
    ]);
    expect(
      model.modules[1]!.items.find((item) => item.kind === "impl"),
    ).toMatchObject({
      signature: "impl String",
      members: [{ name: "score", signature: "fn score(self) -> i32" }],
    });
    expect(content).toContain("<strong>counter</strong>");
    expect(content).toContain("&lt;script&gt;");
    expect(content).not.toMatch(
      /<script>|internal|secret|Private implementation|n \+ 1/,
    );
  },
);
