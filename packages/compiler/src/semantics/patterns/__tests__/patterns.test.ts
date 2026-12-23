import { describe, expect, it } from "vitest";
import type { Analysis } from "../../../api.js";
import { World } from "../../check.js";
import { validateDeclarations } from "../../declarations.js";
import { get } from "../../ir.js";
import { link } from "../../linker/index.js";
import { checkCoverage, planPattern } from "../../patterns.js";

// Avoid instantiating a Wasm module. These tests exercise the typed pattern
// matrix and guard ordering independently of the emitter and the JS host.
const source = `union Chain<T>
  End
  Link { head: T, tail: Chain<T> }

fn inspect(value: (Chain<i32>, Chain<String>)) -> i32
  match value
    (End, _): 0
    (Link { tail: Link }, _): 1
    (Link { head, tail: End }, End): head
    (Link { head, tail: End }, Link { head: other }): head`;

function fixture(input = source) {
  const analysis: Analysis = {
    modules: {},
    definitions: [],
    references: [],
    diagnostics: [],
  };
  const options = { entryPath: "src/main.voyd", source: input };
  const program = link(options, analysis);
  const world = new World({ program, analysis, options });
  validateDeclarations(world);
  const { types } = world;
  const scope = { module: program.entry, env: new Map() };
  const fn = program.entry.ast.declarations.at(-1);
  if (fn?.kind !== "fn" || fn.body?.kind !== "block")
    throw new Error("Expected a function");
  const match = fn.body.items[0];
  if (match?.kind !== "match") throw new Error("Expected a match");
  const type = types.resolve(fn.params[0]!.type!, scope);
  const patterns = match.cases.map((c) => c.pattern);
  return {
    types,
    scope,
    type,
    patterns,
    span: match.span,
    references: analysis.references,
  };
}

describe("pattern specialization", () => {
  it("guards nested projections before accessing payloads and keeps binder types separate", () => {
    const test = fixture();
    const value = { type: test.type, ir: get(test.span, 4, test.type.id) };
    const { condition, bindings } = planPattern({
      ...test,
      pattern: test.patterns[3]!,
      value,
    });
    expect(condition).toMatchObject({
      kind: "binary",
      op: "and",
      left: {
        kind: "binary",
        op: "and",
        left: { op: "is", data: { name: "src::main::Chain::Link<i32>" } },
        right: { op: "is", args: [{ op: "field", data: { name: "tail" } }] },
      },
      right: { op: "is", data: { name: "src::main::Chain::Link<String>" } },
    });
    expect(bindings.map((b) => [b.name, b.value.type.id])).toEqual([
      ["head", "i32"],
      ["other", "String"],
    ]);
    expect(bindings[1]!.value.ir).toMatchObject({
      op: "field",
      data: { name: "head" },
      args: [{ op: "field", data: { name: "1" }, args: [value.ir] }],
    });
  });

  it("specializes recursive payloads only through the tested depth and reports a missing combination", () => {
    const test = fixture();
    expect(() => checkCoverage(test)).not.toThrow();
    expect(() =>
      checkCoverage({ ...test, patterns: test.patterns.slice(0, 3) }),
    ).toThrow(/0\.tail is .*End<i32> and 1 is .*Link<String>/);
  });

  it("checks alias bounds when inferring a candidate from multiple specializations", () => {
    const test = fixture(`object Parcel<T> { value: T }
object Line { count: i32 }
type Counted<T: { count: i32 }> = Parcel<T>
fn inspect(value: Parcel<i32> | Parcel<Line>) -> i32
  match value
    Counted { value }: value.count
    Parcel<i32> { value }: value`);
    const pattern = test.patterns[0]!;
    const value = { type: test.type, ir: get(test.span, 0, test.type.id) };
    const plan = planPattern({ ...test, pattern, value });
    expect(plan.narrowed?.id).toBe("src::main::Parcel<src::main::Line>");
    expect(plan.bindings[0]?.value.type.id).toBe("src::main::Line");
    const type = test.type.variants[0]!;
    expect(() =>
      planPattern({ ...test, pattern, value: { ...value, type } }),
    ).toThrow(/does not satisfy.*Counted/);
  });

  it("links contextual members to their own declaration even when a local type shares a name", () => {
    const input = `mod wire
  pub object Ready { pub n: i32 }
  pub object Waiting {}
  pub object Closed {}
  type Internal = Ready | Waiting | Closed
  pub type State = Internal

object Ready {}
use self::wire::State
fn inspect(value: State) -> i32
  match value
    Ready { n }: n
    Waiting: 0
    Closed: -1`;
    const test = fixture(input);
    checkCoverage(test);
    const ready = test.references.filter(
      ({ span }) => span.start === input.lastIndexOf("Ready"),
    );
    expect(ready.map((r) => r.definition.start)).toEqual([
      input.indexOf("Ready"),
    ]);
    const payload = test.references.find(
      ({ span }) => span.start === input.lastIndexOf("n }"),
    );
    expect(payload?.definition.start).toBe(input.indexOf("n: i32"));

    // An earlier guard may rule out Closed. The remaining anonymous union
    // still gets its contextual names from the imported State alias.
    const type = test.types.union(test.type.variants.slice(0, 2), test.span);
    expect(() =>
      checkCoverage({
        ...test,
        declared: test.type,
        type,
        patterns: test.patterns.slice(0, 2),
      }),
    ).not.toThrow();
  });
});
