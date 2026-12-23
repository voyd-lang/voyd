import binaryen from "binaryen";
import type { IR, Span } from "../semantics/codegen-view/index.js";
import { fail } from "../source.js";
import { valueType } from "./runtime.js";

type Expr = binaryen.ExpressionRef;
type ScalarContext = {
  mod: binaryen.Module;
  panic(span: Span, message: string): Expr;
  temporary(type: binaryen.Type): number;
  sequence(items: Expr[]): Expr;
};
type Integer = "i32" | "i64";
type Float = "f32" | "f64";
type Binary = Extract<IR, { kind: "binary" }>;
type Unary = Extract<IR, { kind: "unary" }>;

export function literal(
  mod: binaryen.Module,
  node: Extract<IR, { kind: "literal" }>,
): Expr {
  const { value, type, span } = node;
  if (type === "void") return mod.nop();
  if (value === null) return mod.ref.null(binaryen.externref);
  switch (type) {
    case "bool":
    case "i32":
      return mod.i32.const(Number(value));
    case "i64":
      return long(mod, BigInt(value));
    case "f32":
      return mod.f32.const(Number(value));
    case "f64":
      return mod.f64.const(Number(value));
  }
  fail(span, `Unknown literal type ${type}`, "emit.literal");
}

export function binary(
  ctx: ScalarContext,
  node: Binary,
  args: [Expr, Expr],
): Expr {
  const { mod } = ctx;
  const [a, b] = args;
  const type = node.left.type;
  if (node.op === "and") return mod.if(a, b, mod.i32.const(0));
  if (node.op === "or") return mod.if(a, mod.i32.const(1), b);
  if (type === "f32" || type === "f64") return floating(mod[type], node, args);
  if (type === "i32" || type === "bool" || type === "i64") {
    const width = type === "bool" ? "i32" : type;
    const int = mod[width];
    switch (node.op) {
      case "==":
        return int.eq(a, b);
      case "!=":
        return int.ne(a, b);
      case "<":
        return int.lt_s(a, b);
      case "<=":
        return int.le_s(a, b);
      case ">":
        return int.gt_s(a, b);
      case ">=":
        return int.ge_s(a, b);
      case "+%":
        return int.add(a, b);
      case "-%":
        return int.sub(a, b);
      case "*%":
        return int.mul(a, b);
      case "+":
      case "-":
      case "*":
      case "/":
      case "%":
        return checkedInteger({ ctx, node, width, args });
    }
  }
  fail(
    node.span,
    `Unknown ${type} binary operator ${node.op}`,
    "emit.operator",
  );
}

export function unary(ctx: ScalarContext, node: Unary, value: Expr): Expr {
  const { mod } = ctx;
  const from = node.value.type;
  if (node.op === "not") return mod.i32.eqz(value);
  if (from === "f32" || from === "f64") {
    switch (node.op) {
      case "abs":
      case "ceil":
      case "floor":
      case "nearest":
      case "sqrt":
      case "trunc":
        return mod[from][node.op](value);
    }
  }
  if (node.op === "-") {
    if (from === "f32" || from === "f64") return mod[from].neg(value);
    if (from === "i32" || from === "i64") {
      const int = mod[from];
      const n = temporary(ctx, from);
      return ctx.sequence([
        n.set(value),
        guard(ctx, node.span, int.eq(n.get(), minimum(mod, from))),
        int.sub(zero(mod, from), n.get()),
      ]);
    }
  }
  if (
    node.op === "i32" ||
    node.op === "i64" ||
    node.op === "f32" ||
    node.op === "f64"
  ) {
    if (node.op === from) return value;
    if (from === "f32" || from === "f64") {
      if (node.op === "i32" || node.op === "i64") {
        return truncate({ ctx, from, to: node.op, value, span: node.span });
      }
      return from === "f32" ? mod.f64.promote(value) : mod.f32.demote(value);
    }
    if (from === "i32" || from === "i64") {
      if (node.op === "i32") return narrow(ctx, node.span, value);
      if (node.op === "i64") return mod.i64.extend_s(value);
      return mod[node.op].convert_s[from](value);
    }
  }
  fail(node.span, `Unknown ${from} unary operator ${node.op}`, "emit.operator");
}

function floating(
  float: binaryen.Module[Float],
  node: Binary,
  [a, b]: [Expr, Expr],
): Expr {
  switch (node.op) {
    case "+":
      return float.add(a, b);
    case "-":
      return float.sub(a, b);
    case "*":
      return float.mul(a, b);
    case "/":
      return float.div(a, b);
    case "min":
    case "max":
      return float[node.op](a, b);
    case "==":
      return float.eq(a, b);
    case "!=":
      return float.ne(a, b);
    case "<":
      return float.lt(a, b);
    case "<=":
      return float.le(a, b);
    case ">":
      return float.gt(a, b);
    case ">=":
      return float.ge(a, b);
  }
  fail(node.span, `Unknown floating operator ${node.op}`, "emit.operator");
}

function checkedInteger({
  ctx,
  node,
  width,
  args: [a, b],
}: {
  ctx: ScalarContext;
  node: Binary;
  width: Integer;
  args: [Expr, Expr];
}): Expr {
  const { mod } = ctx;
  const { op, span } = node;
  const int = mod[width];
  const math = op === "+" ? "add" : op === "-" ? "sub" : "mul";
  if (width === "i32" && op !== "/" && op !== "%") {
    // The exact product of any two signed i32s fits i64.
    return narrow(
      ctx,
      span,
      mod.i64[math](mod.i64.extend_s(a), mod.i64.extend_s(b)),
    );
  }
  const left = temporary(ctx, width);
  const right = temporary(ctx, width);
  const evaluate = [left.set(a), right.set(b)];
  const signedOverflow = () =>
    mod.i32.and(
      int.eq(left.get(), minimum(mod, width)),
      int.eq(right.get(), width === "i64" ? long(mod, -1n) : mod.i32.const(-1)),
    );
  if (op === "/" || op === "%") {
    const nonzero = mod.if(
      int.eqz(right.get()),
      ctx.panic(span, "Integer division by zero"),
    );
    const calculate = op === "/" ? int.div_s : int.rem_s;
    return ctx.sequence([
      ...evaluate,
      nonzero,
      ...(op === "/" ? [guard(ctx, span, signedOverflow())] : []),
      calculate(left.get(), right.get()),
    ]);
  }
  const result = temporary(ctx, "i64");
  const overflow = () => {
    if (op === "*") {
      // Check the inverse operation only when the division is well-defined.
      return mod.if(
        int.eqz(right.get()),
        mod.i32.const(0),
        mod.if(
          signedOverflow(),
          mod.i32.const(1),
          int.ne(int.div_s(result.get(), right.get()), left.get()),
        ),
      );
    }
    // Addition overflows on equal operand signs and a changed result sign.
    // Subtraction overflows on opposite operand signs and a changed sign.
    const signs = int.xor(left.get(), right.get());
    const changed = int.xor(left.get(), result.get());
    const unsafe = op === "+" ? int.xor(signs, long(mod, -1n)) : signs;
    return int.lt_s(int.and(unsafe, changed), long(mod, 0n));
  };
  return ctx.sequence([
    ...evaluate,
    result.set(int[math](left.get(), right.get())),
    guard(ctx, span, overflow()),
    result.get(),
  ]);
}

function narrow(ctx: ScalarContext, span: Span, wide: Expr): Expr {
  const { mod } = ctx;
  const n = temporary(ctx, "i64");
  return ctx.sequence([
    n.set(wide),
    guard(
      ctx,
      span,
      mod.i64.ne(n.get(), mod.i64.extend_s(mod.i32.wrap(n.get()))),
    ),
    mod.i32.wrap(n.get()),
  ]);
}

function truncate({
  ctx,
  from,
  to,
  value,
  span,
}: {
  ctx: ScalarContext;
  from: Float;
  to: Integer;
  value: Expr;
  span: Span;
}): Expr {
  const float = ctx.mod[from];
  const n = temporary(ctx, from);
  const limit = to === "i32" ? 2 ** 31 : 2 ** 63;
  const valid = ctx.mod.i32.and(
    float.ge(n.get(), float.const(-limit)),
    float.lt(n.get(), float.const(limit)),
  );
  return ctx.sequence([
    n.set(float.trunc(value)),
    guard(ctx, span, ctx.mod.i32.eqz(valid)),
    ctx.mod[to].trunc_s[from](n.get()),
  ]);
}

function guard(ctx: ScalarContext, span: Span, overflow: Expr): Expr {
  return ctx.mod.if(overflow, ctx.panic(span, "Integer overflow"));
}

function temporary(ctx: ScalarContext, width: Integer | Float) {
  const type = valueType(width);
  const slot = ctx.temporary(type);
  return {
    get: () => ctx.mod.local.get(slot, type),
    set: (value: Expr) => ctx.mod.local.set(slot, value),
  };
}

function long(mod: binaryen.Module, n: bigint): Expr {
  return mod.i64.const(
    Number(BigInt.asIntN(32, n)),
    Number(BigInt.asIntN(32, n >> 32n)),
  );
}

function minimum(mod: binaryen.Module, width: Integer): Expr {
  return width === "i32" ? mod.i32.const(-2147483648) : long(mod, -(1n << 63n));
}

function zero(mod: binaryen.Module, width: Integer): Expr {
  return width === "i32" ? mod.i32.const(0) : long(mod, 0n);
}
