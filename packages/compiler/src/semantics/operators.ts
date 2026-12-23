import { typeText } from "./type-text.js";
import type { Expr, Expression } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { checkStorageRow } from "./callbacks.js";
import { invokeMethod } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { block, read, runtime, snapshot, type Value } from "./ir.js";
import { subscript } from "./iteration.js";
import { isNumber, same, type Ty } from "./types.js";
import { project } from "./values.js";

type Binary = { op: string; right: Expr; span: Span; expected?: Ty };

export function binary(
  b: Body,
  left: Value,
  { op, right, span, expected }: Binary,
): Value {
  const compare = ["<", "<=", ">=", ">"].includes(op);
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
  const hint = equality ? comparisonHint(b, right, operand) : operand;
  const other = b.expr(right, hint);
  if (other.type.id === "never")
    return { type: other.type, ir: block([left.ir, other.ir], span) };
  if (equality) return equal(b, { left, right: other, op, span });
  if (op === "%" && operand.id.startsWith("f"))
    fail(span, "Remainder requires integer operands");
  b.relations.check(other.type, operand, b.scope.module, span);
  const type = compare ? b.types.get("bool") : operand;
  if (op === "+" && operand.id === "String")
    return { type, ir: runtime(span, "concat", "String", [left.ir, other.ir]) };
  if (!isNumber(operand) && !(compare && operand.id === "bool"))
    fail(span, "Operator " + op + " cannot be applied to " + typeText(operand));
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

type Equality = { left: Value; right: Value; op: "==" | "!="; span: Span };

/** Context can force a literal or branch into the left operand's type
 * before comparison. Let it infer a wider view if it provides one. */
function comparisonHint(b: Body, right: Expr, left: Ty): Ty | undefined {
  if (
    left.kind === "primitive" ||
    b.world.inferringArguments ||
    !["if", "match", "tuple", "record"].includes(right.kind) ||
    (right.kind === "record" && right.type)
  )
    return left;
  const probe = b.world.probe(b);
  probe.world.inferringArguments = true;
  try {
    const inferred = probe.expr(right).type;
    if (
      !b.relations.fits(inferred, left, b.scope.module) &&
      b.relations.fits(left, inferred, b.scope.module)
    )
      return;
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
  }
  return left;
}

/** Only an operand's own declared type can supply the Eq witness. Inferring
 * a fresh union or a shared subset of fields would change the comparison. */
function equal(b: Body, comparison: Equality): Value {
  const { left, right, op, span } = comparison;
  const common = comparisonType(b, comparison);
  const convert = (v: Value) =>
    same(v.type, common) ? v : b.coerce(v, common, v.ir.span);
  const lhs = convert(left);
  const rhs = convert(right);
  const type = b.types.get("bool");
  if (isNumber(common) || common.id === "bool")
    return {
      type,
      ir: {
        kind: "binary",
        span,
        type: "bool",
        op,
        left: lhs.ir,
        right: rhs.ir,
      },
    };
  if (!hasEquality(b, common))
    fail(span, "Type " + typeText(common) + " has no equality implementation");
  const eq = runtime(span, "equal", "bool", [snapshot(lhs), rhs.ir], {
    types: [common.id],
  });
  return {
    type,
    ir:
      op === "=="
        ? eq
        : { kind: "unary", op: "not", value: eq, type: "bool", span },
  };
}

function hasEquality(b: Body, type: Ty) {
  return (
    isNumber(type) ||
    type.id === "bool" ||
    b.catalog.implements(type, b.types.standard("Eq", [type]))
  );
}

function comparisonType(b: Body, { left, right, span }: Equality): Ty {
  const lhs = left.type;
  const rhs = right.type;
  if (same(lhs, rhs)) return lhs;
  const toLeft = b.relations.fits(rhs, lhs, b.scope.module);
  const toRight = b.relations.fits(lhs, rhs, b.scope.module);
  if (!toLeft && !toRight)
    fail(span, "Cannot compare " + typeText(lhs) + " with " + typeText(rhs));
  if (!toRight) return lhs;
  if (!toLeft) return rhs;
  // A trait object nested in an otherwise identical record or tuple can
  // make just one of the two declared views comparable.
  const leftEq = hasEquality(b, lhs);
  const rightEq = hasEquality(b, rhs);
  if (leftEq !== rightEq) return leftEq ? lhs : rhs;
  if (!leftEq)
    fail(
      span,
      "Neither " +
        typeText(lhs) +
        " nor " +
        typeText(rhs) +
        " supports equality",
    );
  // A singleton union and its member are mutually assignable. An
  // intersection can also expose the underlying type plus a trait witness.
  if (lhs.kind === "union" && rhs.kind === "object") return lhs;
  if (rhs.kind === "union" && lhs.kind === "object") return rhs;
  if (lhs.kind === "intersection" && rhs.kind !== "intersection") return rhs;
  if (rhs.kind === "intersection" && lhs.kind !== "intersection") return lhs;
  fail(span, "Ambiguous equality. Give both operands the same declared type");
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
    const value = project(b, source, { name: String(i), span: target.span });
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
