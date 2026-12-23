import type { Expr, Expression } from "../parser/ast.js";
import { CompileError, fail } from "../source.js";
import type { Body } from "./body.js";
import type { Value } from "./ir.js";
import { isNumber, type Ty, type Types } from "./types.js";

/** A suffix fixes the type. A peer or an annotation can supply a type for
 * an unsuffixed literal, but it cannot convert an already typed number. */
export function numberValue(
  types: Types,
  { raw, span }: Expression<"number">,
  expected?: Ty,
): Value {
  const { text, suffix, whole } = parts(raw);
  const context =
    expected && isNumber(expected) && (whole || expected.id.startsWith("f"))
      ? expected.id
      : undefined;
  const id = suffix ?? context ?? (whole ? "i32" : "f64");
  const type = types.get(id);
  const negative = text.startsWith("-");
  const magnitude = negative ? text.slice(1) : text;
  if (id.startsWith("i")) {
    if (!whole) fail(span, "Fractional value cannot be used as " + id);
    const n = negative ? -BigInt(magnitude) : BigInt(magnitude);
    if (BigInt.asIntN(id === "i32" ? 32 : 64, n) !== n)
      fail(span, "Integer literal outside " + id + " range");
    const value = id === "i64" ? n : Number(n);
    return { type, ir: { kind: "literal", type: id, span, value } };
  }
  const value = negative ? -Number(magnitude) : Number(magnitude);
  if (!Number.isFinite(id === "f32" ? Math.fround(value) : value))
    fail(span, "Numeric literal outside " + id + " range");
  return { type, ir: { kind: "literal", type: id, span, value } };
}

/** Only bare literals have a default for overload scoring. In particular
 * the final f32 of the hexadecimal integer 0xff32 is part of the digits. */
export function literalDefault(node: Expr) {
  const literal = signedLiteral(node);
  if (!literal || literal.suffix) return;
  return literal.whole ? "i32" : "f64";
}

/** Find a common expectation for literals before defaulting them. A
 * speculative expression is never emitted or allowed to borrow storage in
 * the caller. An expression needing context can still be checked normally. */
export function numericHint(b: Body, expressions: Expr[]): Ty | undefined {
  const nodes = expressions.map((e) =>
    e.kind === "block" && e.items.length === 1 ? e.items[0]! : e,
  );
  if (!nodes.some(literalDefault)) return;
  let floating = false;
  for (const node of nodes) {
    const literal = signedLiteral(node);
    if (literal?.suffix) return b.types.get(literal.suffix);
    if (literal) {
      floating ||= !literal.whole;
      continue;
    }
    const known = node.kind === "name" && b.local(node.name)?.value.type;
    if (known && isNumber(known)) return known;
  }
  if (!b.world.inferringArguments) {
    for (const node of nodes) {
      if (
        signedLiteral(node) ||
        (node.kind === "name" && b.locals.has(node.name))
      )
        continue;
      try {
        const probe = b.world.probe(b);
        probe.world.inferringArguments = true;
        const { type } = probe.expr(node);
        if (isNumber(type)) return type;
      } catch (error) {
        if (!(error instanceof CompileError)) throw error;
      }
    }
  }
  return floating ? b.types.get("f64") : undefined;
}

function signedLiteral(expr: Expr) {
  const e =
    expr.kind === "unary" && (expr.op === "-" || expr.op === "+")
      ? expr.value
      : expr;
  return e.kind === "number" ? parts(e.raw) : undefined;
}

function parts(input: string) {
  const raw = input.replaceAll("_", "");
  const suffix = (/^-?0x/i.test(raw) ? /i(?:32|64)$/ : /[if](?:32|64)$/).exec(
    raw,
  )?.[0];
  const text = suffix ? raw.slice(0, -suffix.length) : raw;
  const whole = /^-?(?:\d+|0[xX][\da-fA-F]+|0[bB][01]+)$/.test(text);
  return { suffix, whole, text };
}
