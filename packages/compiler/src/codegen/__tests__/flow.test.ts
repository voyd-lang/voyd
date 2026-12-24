import { describe, expect, it } from "vitest";
import type { FunctionView, IR } from "../../semantics/codegen-view/index.js";
import { analyzeSuspension } from "../continuations/analysis.js";
import { planFlow } from "../continuations/flow.js";

const span = { file: "flow.voyd", start: 3, end: 10 };
const unit: IR = { kind: "literal", type: "void", span, value: null };
const get = (slot: number, type = "i32"): IR => ({
  kind: "get",
  slot,
  type,
  span,
});
const set = (slot: number, value: IR): IR => ({
  kind: "set",
  slot,
  value,
  type: "void",
  span,
});
const block = (...items: IR[]): IR => ({
  kind: "block",
  items,
  type: items.at(-1)!.type,
  span,
});
const call = (target: string, args: IR[] = [], type = "i32"): IR => ({
  kind: "call",
  target,
  args,
  type,
  span,
});
const flow = (body: IR, params: string[] = [], result = body.type) =>
  planFlow(
    {
      id: "f",
      params,
      locals: [],
      body,
      result,
      exportNames: [],
      effects: [],
      span,
    },
    (op) =>
      op.kind === "call"
        ? op.target === "wait"
        : op.kind === "runtime" && op.op === "escape",
  );

describe("continuation flow", () => {
  it("groups compatible callbacks even when results widen or signatures are erased", () => {
    const fn = (id: string, params: string[], body: IR): FunctionView => ({
      id,
      params,
      body,
      span,
      result: body.type,
      locals: [],
      effects: [],
      exportNames: [],
    });
    const closure = (name: string, type: string): IR => ({
      kind: "runtime",
      op: "closure",
      type,
      args: [],
      data: { name },
      span,
    });
    const invoke: IR = {
      kind: "runtime",
      op: "invoke",
      type: "Wide",
      span,
      args: [get(0, "request"), get(1, "i32")],
    };
    const build = (other: string) => [
      fn("other", [other], {
        kind: "runtime",
        op: "perform",
        type: "Small",
        span,
        args: [],
      }),
      fn("sync", ["i32"], get(0)),
      fn(
        "make",
        [],
        block(closure("other", "otherType"), closure("sync", "pureType")),
      ),
      fn("caller", ["request", "i32"], invoke),
    ];
    const signature = (input: string, result: string) => ({
      kind: "fn" as const,
      args: [input, result],
      name: "callback",
    });
    const common = {
      request: signature("i32", "Wide"),
      pureType: signature("i32", "i32"),
    };
    const analyze = (input: string) =>
      analyzeSuspension(build(input), {
        ...common,
        otherType: signature(input, "Small"),
      });
    expect(analyze("String").suspends(invoke)).toBe(false);
    expect(analyze("i32").suspends(invoke)).toBe(true);
    expect(analyzeSuspension(build("String"), common).suspends(invoke)).toBe(
      true,
    );
    expect(analyzeSuspension(build("String")).suspends(invoke)).toBe(true);
  });

  it("stages earlier operands before a later argument mutates storage and waits", () => {
    const observe = call("observe", [get(1)]);
    const wait = call("wait", [get(0)]);
    const body = call("collect", [
      get(0),
      observe,
      block(set(0, get(1)), wait),
      get(0),
    ]);
    const before = structuredClone(body);
    const { blocks, locals } = flow(body, ["i32", "i32"]);
    expect(body).toEqual(before);
    expect(locals).toEqual(["i32", "i32", "i32"]);
    expect(blocks[0]).toEqual({
      items: [set(2, get(0)), set(3, observe), set(0, get(1))],
      exit: { kind: "suspend", call: wait, next: 1, slot: 4 },
      live: [0, 1],
    });
    expect(blocks[1]).toEqual({
      items: [],
      exit: {
        kind: "return",
        value: call("collect", [get(2), get(3), get(4), get(0)]),
      },
      live: [0, 2, 3, 4],
    });
  });

  it("computes live inputs through a continue edge and kills overwritten answers", () => {
    const test = call("wait", [get(0)], "bool");
    const update = call("wait", [get(1)]);
    const branch: IR = {
      kind: "if",
      span,
      type: "never",
      condition: get(2, "bool"),
      yes: { kind: "continue", span, type: "never" },
      no: { kind: "break", span, type: "never" },
    };
    const loop: IR = {
      kind: "while",
      condition: test,
      span,
      type: "void",
      body: block(set(0, update), branch),
    };
    const { blocks } = flow(block(loop, get(3)), ["i32", "i32", "bool", "i32"]);
    const head = blocks.findIndex(
      ({ exit }) => exit.kind === "suspend" && exit.call.type === "bool",
    );
    const body = blocks.find(
      ({ exit }) => exit.kind === "suspend" && exit.call.type === "i32",
    )!;
    const done = blocks.findIndex(({ exit }) => exit.kind === "return");
    expect(blocks[head].live).toEqual([0, 1, 2, 3]);
    expect(body.live).toEqual([1, 2, 3]);
    const exit = body.exit;
    if (exit.kind !== "suspend") throw new Error("Missing loop wait");
    expect(exit.slot).toBe(0);
    const after = blocks[exit.next];
    expect(after.live).toEqual([0, 1, 2, 3]);
    if (after.exit.kind !== "branch") throw new Error("Missing loop branch");
    expect(blocks[after.exit.yes].exit).toEqual({ kind: "jump", to: head });
    expect(blocks[after.exit.no].exit).toEqual({ kind: "jump", to: done });
  });

  it.each(["and", "or"])("short circuits %s before a tail wait", (op) => {
    const left = get(0, "bool");
    const right = call("wait", [], "bool");
    const { blocks } = flow(
      { kind: "binary", op, left, right, type: "bool", span },
      ["bool"],
    );
    const { exit } = blocks[0];
    if (exit.kind !== "branch") throw new Error("Missing short circuit");
    expect(exit.condition).toEqual(left);
    expect(blocks[op === "and" ? exit.yes : exit.no].exit).toEqual({
      kind: "tail",
      call: right,
    });
    expect(blocks[op === "and" ? exit.no : exit.yes].exit).toMatchObject({
      kind: "return",
      value: { kind: "literal", value: op === "or" },
    });
  });

  it("keeps a tail wait through unit literals but drops an unwanted value on return", () => {
    const wait = call("wait", [], "void");
    const { blocks } = flow(block(wait, unit, unit));
    expect(blocks.map((b) => b.exit)).toEqual([{ kind: "tail", call: wait }]);
    const value = call("wait");
    expect(flow(block(value, unit)).blocks.map((b) => b.exit)).toEqual([
      { kind: "suspend", call: value, slot: null, next: 1 },
      { kind: "return", value: unit },
    ]);
  });

  it("synthesizes a stored unit locally without capturing an old or absent value", () => {
    const wait = call("wait", [], "void");
    const binding = { ...set(0, wait), span: { ...span, start: 0 } };
    const body = block(binding, call("use", [get(0, "void")]));
    const { blocks } = flow(body, ["void"]);
    expect(blocks[0].exit).toEqual({
      kind: "suspend",
      call: wait,
      slot: null,
      next: 1,
    });
    expect(blocks[1].live).toEqual([]);
    expect(blocks[1].items).toEqual([{ ...binding, value: unit }]);
  });

  it("closes both paths of a nested return or escape before unreachable operands", () => {
    const wait = call("wait");
    const escape: IR = {
      kind: "runtime",
      op: "escape",
      type: "never",
      span,
      args: [],
    };
    const branch: IR = {
      kind: "if",
      type: "never",
      span,
      condition: get(0, "bool"),
      yes: { kind: "return", type: "never", span, value: wait },
      no: escape,
    };
    const { blocks } = flow(call("unreachable", [branch, wait]), ["bool"]);
    expect(blocks.map((b) => b.exit)).toEqual([
      { kind: "branch", condition: get(0, "bool"), yes: 1, no: 2 },
      { kind: "tail", call: wait },
      { kind: "tail", call: escape },
    ]);
  });
});
