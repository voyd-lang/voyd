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

it("documents only reachable exports, including renamed items, methods and parameter comments", async () => {
  const { content, model, diagnostics } = await generateDocumentation({
    entryPath: "pkg.voyd",
    namespace: "scoreboard",
    source: `//! Product API
pub use self::scores::{ Count as Score, advance }
pub mod rules
  //! Scoring rules
  pub let bonus = 1
  impl String
    pub fn score(self) -> i32 = 0
    fn secret(self) -> i32 = 0
`,
    files: {
      "scores.voyd": `/// A **counter** with <script>untrusted()</script> text.
pub object Count {
  /// Current score.
  pub value: i32,
  internal: bool
}
impl Count
  pub fn doubled(self) -> i32 = 2
  fn secret(self) -> i32 = 17

pub fn advance(
  /// Current points.
  n: i32
) -> i32 = n + 1

pub fn internal_use() -> i32 = 9`,
    },
  });
  expect(diagnostics).toEqual([]);
  expect(JSON.parse(renderDocumentationJson({ model })).modules).toMatchObject([
    { id: "scoreboard", documentation: "Product API" },
    { id: "scoreboard::rules", documentation: "Scoring rules" },
  ]);
  const api = model.modules[0]!.items;
  expect(api.find((item) => item.name === "Score")).toMatchObject({
    signature: "pub object Score",
    members: [
      { name: "value", documentation: "Current score." },
      { name: "doubled" },
    ],
  });
  expect(api.find((item) => item.name === "advance")?.parameterDocs).toEqual([
    { name: "n", documentation: "Current points." },
  ]);
  expect(
    model.modules[1]!.items.find((item) => item.kind === "impl"),
  ).toMatchObject({
    signature: "impl String",
    members: [{ name: "score", signature: "pub fn score(self) -> i32" }],
  });
  expect(content).toContain("<strong>counter</strong>");
  expect(content).toContain("&lt;script&gt;");
  expect(content).not.toMatch(/<script>|internal|secret|n \+ 1/);
});
