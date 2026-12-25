import { describe, expect, it } from "vitest";
import { CompileError } from "../../source.js";
import { parse, type Expr } from "../index.js";

const file = "module.voyd";
const read = (source: string) => parse({ file, source });

const bodyOf = (source: string): Expr => {
  const [fn] = read(source).declarations;
  if (fn.kind !== "fn" || !fn.body)
    throw new Error("Expected one function with a body");
  return fn.body;
};

const parseError = (source: string, target: string) => {
  try {
    read(source);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    const { span, phase, message } = error.diagnostic;
    expect(phase).toBe("parse");
    expect(source.slice(span.start, span.end)).toBe(target);
    return message;
  }
  throw new Error(`Unexpectedly parsed ${source}`);
};

describe("parser source contract", () => {
  it("keeps documentation and UTF-16 offsets through CRLF, nested modules and attributes", () => {
    const source = [
      "#!no_prelude",
      "//! Delivery 🚲",
      "mod api",
      "  //! The transport.",
      "  /// Send a package.",
      '  @external(id: "owner:delivery/driver@1")',
      "  pub fn send(",
      "    /// Tracking number",
      "    { number id: i32 }",
      "  ) -> void",
      "  /// Detached by a blank line",
      "",
      "  pub obj Parcel {",
      "    /// A label",
      "    name?: String",
      "    /// Local tracking number",
      "    priv number: i32",
      "  }",
    ].join("\r\n");
    const module = read(source);
    expect(module).toMatchObject({
      noPrelude: true,
      doc: "Delivery 🚲",
      span: { file, start: 0, end: source.length },
    });
    const [sub] = module.declarations;
    if (sub.kind !== "mod") throw new Error("Expected an inline module");
    expect(sub.doc).toBe("The transport.");
    const [send, parcel] = sub.declarations;
    const start = source.indexOf("send");
    expect(send).toMatchObject({
      nameSpan: { file, start, end: start + 4 },
      doc: "Send a package.",
      attrs: [{ name: "external", args: { id: "owner:delivery/driver@1" } }],
      params: [{ label: "number", name: "id", doc: "Tracking number" }],
    });
    expect(parcel.doc).toBeUndefined();
    expect(parcel).toMatchObject({
      fields: [
        { optional: true, pub: true, name: "name", doc: "A label" },
        { pub: false, name: "number", doc: "Local tracking number" },
      ],
    });
  });

  it("expands use groups while retaining each terminal or alias span", () => {
    const source = "pub use src::{math::{Point as P, '+'}, jobs::all}";
    const uses = read(source).declarations;
    expect(uses).toMatchObject([
      { path: "src::math::Point", alias: "P", name: "P" },
      { path: "src::math::+", name: "+" },
      { path: "src::jobs::all", name: "all" },
    ]);
    expect(
      uses.map((node) =>
        source.slice(node.nameSpan!.start, node.nameSpan!.end),
      ),
    ).toEqual(["P", "'+'", "all"]);
    expect(
      uses.map(
        (node) =>
          node.kind === "use" &&
          node.pathSpans?.map(({ start, end }) => source.slice(start, end)),
      ),
    ).toEqual([
      ["src", "math", "Point"],
      ["src", "math", "'+'"],
      ["src", "jobs", "all"],
    ]);
  });

  it("returns a precise diagnostic for malformed layout and delimited syntax", () => {
    for (const [source, target] of [
      ["fn f()\n    1", "1"],
      ["fn f()\n  if true:\n    1\n    else: 2", "else"],
      ["fn f() = <panel>Hi</other>", "other"],
      ['fn f() = "no end', '"'],
      ['@effect(id: "x", id: "y")\ntrait Effect', "id"],
      ["@effect(id: missing_quotes)\ntrait Effect", "missing_quotes"],
      ["use src::{}", "{"],
      ["fn f({}) = 0", "{"],
      ["fn f()\n  match x\n    List<i32>::Cons<String>: 0", "String"],
      ["fn f()\n  try\n    load()\n  Store::load<i32>(tail): tail(1)", "i32"],
    ]) {
      parseError(source, target);
    }
  });

  it("points at the unfinished token while editing", () => {
    expect(parseError("fn f() = 'is", "'")).toMatch(/quoted name/);
    expect(parseError('fn f() = "Hi\\', "\\")).toMatch(/escape/);
    expect(parseError('fn f() = "Hi ${name', "${")).toMatch(/interpolation/);
    expect(parseError("fn f() = view(x,", "(")).toMatch(/Unclosed/);
    expect(parseError("fn f() = values[2", "[")).toMatch(/Unclosed/);
    expect(parseError("fn f()\n \tname", " \t")).toMatch(/Indentation/);
    expect(parseError("fn f() = x + // todo\r\n", "+")).toMatch(/operand/);
    for (const literal of ["0b102", "0x", "1e+", "3_4_", "7i64f32", "2π"])
      expect(parseError("fn f() = " + literal, literal)).toMatch(/numeric/);
    expect(parseError("fn f() = if a then: 1else: 2", "1else")).toMatch(
      /separator/,
    );
  });

  it("keeps declarations and operands from consuming a dedented line", () => {
    for (const [source, target] of [
      ["fn\nf() = 1", "f"],
      ["fn f()\n  let x\n= 1", "="],
      ["fn f()\n  let x:\ni32 = 1", "i32"],
      ["fn f()\n  while\nready: break", "ready"],
      ["fn f()\n  if true\n: 1", ":"],
      ["fn f()\n  -\n42", "42"],
      ["fn f()\n  x.\ny", "y"],
      ["fn f()\n  src::\nvalue", "value"],
    ]) {
      expect(parseError(source, target)).toMatch(/line break|indent/i);
    }
  });

  it("reports deeply nested input as a source error before exhausting the host stack", () => {
    const source = `fn f() = ${"(".repeat(2048)}0${")".repeat(2048)}`;
    expect(() => read(source)).toThrowError(CompileError);
    expect(() => read(source)).toThrowError(/nesting/);
  });
});

describe("expression tree construction", () => {
  it("keeps wrapped operands aligned across precedence levels and member calls", () => {
    const body = bodyOf(
      [
        "fn f()",
        "  base +",
        "    scale *",
        "    price.",
        "    round().",
        "    amount",
      ].join("\n"),
    );
    expect(body).toMatchObject({
      items: [
        {
          op: "+",
          right: { op: "*", right: { kind: "member", name: "amount" } },
        },
      ],
    });
  });

  it("distinguishes adjacent comparisons from generic calls across commas", () => {
    const body = bodyOf(
      "fn f()\n  let x: Box<i32>=build<Box<i32>,String>(s)\n  check(a<b,c>=d,e<f,g>2)",
    );
    expect(body).toMatchObject({
      items: [
        {
          type: { name: "Box" },
          value: {
            callee: {
              name: "build",
              args: [{ name: "Box" }, { name: "String" }],
            },
          },
        },
        {
          args: ["<", ">=", "<", ">"].map((op) => ({
            value: { kind: "binary", op },
          })),
        },
      ],
    });
  });

  it("continues a range after its operator and keeps a slice endpoint optional", () => {
    const body = bodyOf(
      "fn f()\n  let bounds = 0x1_0i64..=\n    2_000i64\n  xs[3..]",
    );
    expect(body).toMatchObject({
      items: [
        {
          value: {
            kind: "range",
            start: { raw: "0x1_0i64" },
            end: { raw: "2_000i64" },
          },
        },
        { index: { kind: "range", start: { raw: "3" }, end: undefined } },
      ],
    });
  });

  it("disambiguates owner and method arguments, comparisons, ranges and tuple projection", () => {
    const source =
      "fn test() = (m::Box<i32>::of<String>(a.1.0), x<y, 0..=9, a.M<String>::get())";
    const body = bodyOf(source);
    expect(body).toMatchObject({
      kind: "tuple",
      items: [
        {
          kind: "call",
          callee: {
            name: "m::Box::of",
            ownerArgs: [{ name: "i32" }],
            args: [{ name: "String" }],
          },
          args: [
            {
              value: {
                kind: "member",
                name: "0",
                receiver: { kind: "member", name: "1" },
              },
            },
          ],
        },
        { kind: "binary", op: "<" },
        {
          kind: "range",
          inclusive: true,
          start: { raw: "0" },
          end: { raw: "9" },
        },
        {
          callee: {
            name: "get",
            trait: { name: "M", args: [{ name: "String" }] },
          },
        },
      ],
    });
    if (body.kind !== "tuple") throw new Error("Expected a tuple");
    const locations = [body.items[0], body.items[3]].map((call) => {
      if (
        call.kind !== "call" ||
        (call.callee.kind !== "name" && call.callee.kind !== "member")
      )
        throw new Error("Expected a qualified call");
      const { nameSpan, ownerSpan } = call.callee;
      return [
        source.slice(ownerSpan!.start, ownerSpan!.end),
        source.slice(nameSpan!.start, nameSpan!.end),
      ];
    });
    expect(locations).toEqual([
      ["m::Box<i32>", "of"],
      ["M<String>", "get"],
    ]);
  });

  it("switches between raw markup and expressions, including nested string interpolation", () => {
    const body = bodyOf(
      [
        "fn card(name: String) = <user-card",
        '  class="tip"',
        "  highlighted={true}>",
        "  Hi {name}! <input disabled />",
        '  {"path // ${label("x", { name })}"}',
        "</user-card>",
      ].join("\n"),
    );
    expect(body).toMatchObject({
      kind: "html",
      name: "user-card",
      attrs: [
        { name: "class", value: { parts: ["tip"] } },
        { name: "highlighted", value: { value: true } },
      ],
      children: [
        { parts: ["Hi "] },
        { name: "name" },
        { parts: ["! "] },
        {
          kind: "html",
          name: "input",
          attrs: [{ name: "disabled", value: { value: true } }],
        },
        { parts: ["path // ", { kind: "call", callee: { name: "label" } }] },
      ],
    });
  });

  it("bounds an aligned handler and keeps the next qualified call outside the try", () => {
    const body = bodyOf(
      [
        "fn f()",
        "  try open",
        "    load()",
        "  Service<i32>::read(resume, key: i32):",
        "    resume(key)",
        "  Service<i32>::read(1)",
      ].join("\n"),
    );
    expect(body).toMatchObject({
      kind: "block",
      items: [
        {
          kind: "try",
          open: true,
          handlers: [
            {
              trait: { name: "Service", args: [{ name: "i32" }] },
              name: "read",
              mode: "resume",
              params: [{ name: "key" }],
            },
          ],
        },
        { kind: "call", callee: { name: "Service::read" } },
      ],
    });
  });

  it("preserves the specializations and distinct reference spans of qualified patterns", () => {
    const source =
      "fn f(list: List<i32>)\n  match list\n    List<i32>::Cons as 'node': node.head";
    const body = bodyOf(source);
    if (body.kind !== "block" || body.items[0].kind !== "match")
      throw new Error("Expected a match");
    const value = body.items[0].cases[0].pattern;
    if (value.kind !== "variant") throw new Error("Expected a variant pattern");
    expect(value).toMatchObject({
      name: "List::Cons",
      as: "node",
      args: [{ name: "i32" }],
    });
    expect(source.slice(value.nameSpan!.start, value.nameSpan!.end)).toEqual(
      "Cons",
    );
    expect(source.slice(value.asSpan!.start, value.asSpan!.end)).toEqual(
      "'node'",
    );
  });
});
