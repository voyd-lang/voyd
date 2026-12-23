import { describe, expect, it } from "vitest";
import { get } from "../../ir.js";
import { link } from "../../linker/index.js";
import { checkCoverage, planPattern } from "../../patterns.js";
import { Types } from "../../types.js";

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

function fixture() {
  const program = link(
    { entryPath: "src/main.voyd", source },
    { modules: {}, definitions: [], references: [], diagnostics: [] },
  );
  const types = new Types(program);
  const scope = { module: program.entry, env: new Map() };
  const fn = program.entry.ast.declarations.at(-1);
  if (fn?.kind !== "fn" || fn.body?.kind !== "block") throw new Error("Expected a function");
  const match = fn.body.items[0];
  if (match?.kind !== "match") throw new Error("Expected a match");
  const type = types.resolve(fn.params[0]!.type!, scope);
  const patterns = match.cases.map((c) => c.pattern);
  return { types, scope, type, patterns, span: match.span };
}

describe("pattern specialization", () => {
  it("guards nested projections before accessing payloads and keeps binder types separate", () => {
    const test = fixture();
    const value = { type: test.type, ir: get(test.span, 4, test.type.id) };
    const { condition, bindings } = planPattern({ ...test, pattern: test.patterns[3]!, value });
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
    expect(() => checkCoverage({ ...test, patterns: test.patterns.slice(0, 3) })).toThrow(
      /0\.tail is .*End<i32> and 1 is .*Link<String>/,
    );
  });
});
