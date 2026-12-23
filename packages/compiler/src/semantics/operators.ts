import type { Expr, Expression } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { checkStorageRow } from "./callbacks.js";
import { invokeMethod } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { block, read, runtime, snapshot, type Value } from "./ir.js";
import { subscript } from "./iteration.js";
import { isNumber, type Ty } from "./types.js";
import { project } from "./values.js";

type Binary = { op: string; right: Expr; span: Span; expected?: Ty };

export function binary(
  b: Body,
  left: Value,
  { op, right, span, expected }: Binary,
): Value {
  const compare = ["==", "!=", "<", "<=", ">=", ">"].includes(op);
  const equality = op === "==" || op === "!=";
  const { type: operand } = left;
  if (operand.id === "never") {
    // There will be no receiver. Still check the remaining source for errors.
    b.world.probe(b).expr(right, expected);
    return left;
  }
  if (
    !isNumber(operand) &&
    !equality &&
    operand.id !== "String" &&
    operand.id !== "bool"
  ) {
    // Keep the right operand as syntax until overload selection. Quoted
    // operator methods use the ordinary argument hints and staging rules.
    return invokeMethod(b, left, {
      name: op,
      span,
      expected,
      args: [{ span: right.span, value: right, mutable: false }],
    });
  }
  const other = b.expr(right, operand);
  if (other.type.id === "never")
    return { type: other.type, ir: block([left.ir, other.ir], span) };
  if (op === "%" && operand.id.startsWith("f"))
    fail(span, "Remainder requires integer operands");
  b.relations.check(other.type, operand, b.scope.module, span);
  const type = compare ? b.types.get("bool") : operand;
  if (equality && !isNumber(operand) && operand.id !== "bool") {
    if (!b.catalog.implements(operand, b.types.standard("Eq", [operand])))
      fail(span, "Type " + operand.id + " has no equality implementation");
    const eq = runtime(span, "equal", "bool", [snapshot(left), other.ir], {
      types: [operand.id],
    });
    return {
      type,
      ir:
        op === "=="
          ? eq
          : { kind: "unary", op: "not", value: eq, type: "bool", span },
    };
  }
  if (op === "+" && operand.id === "String")
    return { type, ir: runtime(span, "concat", "String", [left.ir, other.ir]) };
  if (!isNumber(operand) && !(compare && operand.id === "bool"))
    fail(span, "Operator " + op + " cannot be applied to " + operand.id);
  return {
    type,
    ir: {
      kind: "binary",
      span,
      type: type.id,
      op,
      left: left.ir,
      right: other.ir,
    },
  };
}

export function assign(
  b: Body,
  { left, right, op, span }: Expression<"assign" | "binary">,
): Value {
  if (left.kind === "index" && op === "=") return subscript(b, left, right);
  if (left.kind === "tuple" && op === "=")
    return destructure(b, { span, right, targets: left.items });
  const lhs = b.storage(b.expr(left));
  if (!lhs.place) fail(span, "Cannot assign to immutable storage", "access");
  const items: IR[] = [];
  // A compound update needs the same place for its read and its write. The
  // place expression may itself invoke a chain with observable side effects.
  const place =
    op === "=" || lhs.place.kind === "get"
      ? lhs.place
      : b.store(lhs.place, items);
  const value =
    op === "="
      ? b.expr(right, lhs.type)
      : binary(
          b,
          { ...lhs, place, ir: read(place, lhs.type, left.span) },
          {
            op: op.slice(0, -1),
            right,
            span,
            expected: lhs.type,
          },
        );
  const write = assignment(b, { lhs, place, value, span });
  return b.void(items.length ? block([...items, write], span) : write);
}

function destructure(
  b: Body,
  { targets, right, span }: { targets: Expr[]; right: Expr; span: Span },
) {
  const items: IR[] = [];
  const rhs = b.expr(right);
  if (rhs.type.kind !== "tuple" || rhs.type.args.length !== targets.length)
    fail(span, "Incompatible tuple assignment");
  const source = { type: rhs.type, ir: b.store(snapshot(rhs), items) };
  targets.forEach((target, i) => {
    const lhs = b.storage(b.expr(target));
    if (!lhs.place)
      fail(target.span, "Tuple assignment requires writable storage", "access");
    const value = project(b, source, String(i), target.span);
    items.push(
      assignment(b, { lhs, place: lhs.place, value, span: target.span }),
    );
  });
  return b.void(block(items, span));
}

function assignment(
  b: Body,
  {
    lhs,
    place,
    value,
    span,
  }: { lhs: Value; place: IR; value: Value; span: Span },
) {
  const assigned = b.coerce(value, lhs.type, span);
  checkStorageRow(assigned.type, lhs.type, span);
  b.written(lhs);
  return runtime(span, "write", "void", [place, snapshot(assigned)]);
}
