import { loopBody } from "./flow.js";
import type { Expr, Expression } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { invokeMethod } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import {
  atPlace,
  block,
  get,
  runtime,
  select,
  set,
  unit,
  type Value,
} from "./ir.js";
import type { Ty } from "./types.js";
import { optionalPayload } from "./values.js";

type Traversal = {
  setup: IR[];
  condition: IR;
  fetch: IR[];
  item: Value;
  advance?: IR;
};

export function forLoop(b: Body, e: Expression<"for">): Value {
  const { span } = e;
  const source = b.expr(e.source);
  const plan = integralRange(b, source, span) ?? iteratorLoop(b, source, span);
  const { body } = loopBody(b, (b) =>
    b.scoped(e.body.span, () => {
      const items = [
        ...plan.fetch,
        ...b.bindPattern(e.pattern, plan.item, false),
      ];
      // Bind a snapshot before advancing, then enter the body. Even a continue
      // from inside a handler must see the next item when it reaches the test.
      if (plan.advance) items.push(plan.advance);
      b.loops++;
      try {
        items.push(b.expr(e.body, undefined, true).ir);
      } finally {
        b.loops--;
      }
      return block(items, span);
    }),
  );
  const loop: IR = {
    kind: "while",
    type: "void",
    span,
    condition: plan.condition,
    body,
  };
  return b.void(block([...plan.setup, loop], span));
}

export function subscript(
  b: Body,
  e: Expression<"index">,
  write?: Expr,
): Value {
  const { span } = e;
  const args = [e.index, ...(write ? [write] : [])].map((value) => ({
    value,
    span: value.span,
    mutable: false,
  }));
  return invokeMethod(b, b.expr(e.receiver), {
    span,
    name: write ? "subscript_set" : "subscript_get",
    args,
  });
}

function iteratorLoop(b: Body, source: Value, span: Span): Traversal {
  const iterator = invokeMethod(b, source, { name: "iter", span, args: [] });
  const setup: IR[] = [];
  const cursor = b.store(runtime(span, "cell", "$place", [iterator.ir]), setup);
  const next = invokeMethod(b, atPlace(iterator.type, cursor), {
    name: "next",
    span,
    args: [],
  });
  const type = optionalPayload(next.type);
  if (!type) fail(span, "Iterator.next must produce an Optional");
  const fetch: IR[] = [];
  const item = b.store(next.ir, fetch);
  const done = runtime(span, "is", "bool", [item], { name: "None" });
  fetch.push(
    select(
      span,
      "void",
      done,
      { kind: "break", span, type: "never" },
      unit(span),
    ),
  );
  return {
    setup,
    fetch,
    condition: { kind: "literal", span, type: "bool", value: true },
    item: {
      type,
      ir: runtime(span, "field", type.id, [item], { name: "value" }),
    },
  };
}

/** Specialize only bounded range expressions with the standard iteration
 * protocol. A named Range can have an omitted endpoint and needs the usual
 * runtime checks. An extension or competing trait must go through lookup. */
function integralRange(
  b: Body,
  source: Value,
  span: Span,
): Traversal | undefined {
  const { type, ir } = source;
  if (
    ir.kind !== "runtime" ||
    ir.op !== "range" ||
    type.kind !== "builtin" ||
    type.origin !== b.types.std.get("Range")
  )
    return;
  if (ir.data?.name !== "inclusive" && ir.data?.name !== "exclusive") return;
  const element = type.args[0];
  const [start, end] = ir.args;
  if (
    ir.args.length !== 2 ||
    (element?.id !== "i32" && element?.id !== "i64") ||
    start?.type !== element.id ||
    end?.type !== element.id
  )
    return;
  const iter = standardMethod(b, type, "iter");
  if (!iter) return;
  const next = standardMethod(
    b,
    b.types.standard("Iterator", [element]),
    "next",
  );
  if (!next) return;
  // Preserve the implicit method links used by the language server.
  for (const decl of [iter, next]) {
    b.world.analysis.references.push({
      span,
      definition: decl.nameSpan ?? decl.span,
    });
  }

  const setup: IR[] = [];
  const cursor = local(b, start, setup);
  const limit = b.store(end, setup);
  const item = { type: element, ir: cursor.value };
  const test = (op: string): IR => ({
    kind: "binary",
    op,
    span,
    type: "bool",
    left: cursor.value,
    right: limit,
  });
  // Both loops only advance when the cursor is strictly below the end.
  // The native addition is exact even at the largest signed endpoint.
  const step = cursor.write({
    kind: "binary",
    op: "+%",
    span,
    type: element.id,
    left: cursor.value,
    right: {
      kind: "literal",
      span,
      type: element.id,
      value: element.id === "i64" ? 1n : 1,
    },
  });
  if (ir.data?.name === "exclusive") {
    return { setup, fetch: [], item, condition: test("<"), advance: step };
  }
  const active = local(b, test("<="), setup);
  const stop = active.write({
    kind: "literal",
    span,
    type: "bool",
    value: false,
  });
  const advance = select(span, "void", test("=="), stop, step);
  return { setup, fetch: [], item, condition: active.value, advance };
}

function standardMethod(b: Body, type: Ty, name: "iter" | "next") {
  const [method, ...others] = b.catalog
    .methods(type, name, { from: b.scope.module })
    .flat();
  const trait = b.types.std.get(name === "iter" ? "Sequence" : "Iterator");
  if (
    others.length ||
    !method?.module.trusted ||
    !trait ||
    method.trait?.origin !== trait
  )
    return;
  return method.decl;
}

function local(b: Body, initial: IR, setup: IR[]) {
  const { params, locals } = b.fn.view;
  const slot = params.length + locals.push(initial.type) - 1;
  const value = get(initial.span, slot, initial.type);
  const write = (ir: IR) => set(ir.span, slot, ir);
  setup.push(write(initial));
  return { value, write };
}
