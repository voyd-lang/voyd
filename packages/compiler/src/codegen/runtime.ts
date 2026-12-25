import binaryen from "binaryen";
import {
  defineFixedArray,
  type FixedArray,
} from "@voyd-lang/lib/binaryen-gc/index.js";
import type {
  Artifact,
  IR,
  Span,
  TypeId,
} from "../semantics/codegen-view/index.js";
import type { Program } from "./plan.js";

type Expr = binaryen.ExpressionRef;
type Type = binaryen.Type;
const { eqref, i32, none } = binaryen;

/** Code generation uses native Wasm scalar types. The reference convention is
 * shared by operands of polymorphic helpers and captured continuation slots. */
export class Runtime {
  readonly artifact: Artifact;
  private readonly vector: FixedArray;

  constructor(
    readonly mod: binaryen.Module,
    readonly program: Program,
  ) {
    this.artifact = program.artifact;
    this.vector = defineFixedArray(mod, eqref, "Vec");
  }

  symbol(id: string, span: Span) {
    return this.program.symbol(id, span);
  }

  token(value: string) {
    return this.mod.i32.const(this.program.id(value));
  }

  site(node: IR) {
    return this.mod.i32.const(this.program.site(node));
  }

  frame(op: "enter" | "leave"): Expr {
    return this.mod.call(op, [], none);
  }

  literal(value: string): Expr {
    const slot = this.program.literals.get(value);
    return slot === undefined
      ? this.mod.call("literal", [this.token(value)], eqref)
      : this.mod.call(
          "sourceLiteral",
          [this.token(value), this.mod.i32.const(slot)],
          eqref,
        );
  }

  pack(values: Expr[], reserve: (type: Type) => number): Expr {
    return this.vector.create(values, reserve);
  }

  at(vec: Expr, index: number): Expr {
    return this.mod.call("at", [vec, this.mod.i32.const(index)], eqref);
  }

  box(id: TypeId, value: Expr): Expr {
    if (id === "void" || id === "never") {
      const result = binaryen.getExpressionType(value);
      if (result === binaryen.unreachable) return value;
      return this.mod.block(
        null,
        [
          result === none ? value : this.mod.drop(value),
          this.mod.ref.null(eqref),
        ],
        eqref,
      );
    }
    return valueType(id) === eqref
      ? value
      : this.mod.call(`box.${id}`, [value], eqref);
  }

  unbox(id: TypeId, value: Expr): Expr {
    const type = valueType(id);
    return type === eqref ? value : this.mod.call(`unbox.${id}`, [value], type);
  }

  invoke(
    node: Extract<IR, { kind: "runtime" }>,
    args: Expr,
    spans: Map<Expr, Span>,
  ): Expr {
    const name = "op." + node.op;
    if (!this.mod.getFunction(name))
      throw new Error(`Unknown Wasm primitive ${node.op}`);
    const result = this.mod.call(name, [this.site(node), args], eqref);
    spans.set(result, node.span);
    return this.unbox(node.type, result);
  }

  panic(span: Span, message: string, spans: Map<Expr, Span>): Expr {
    const index =
      this.artifact.sites.push({
        op: "panic",
        span,
        type: "never",
        inputs: [],
        name: message,
      }) - 1;
    const panic = this.mod.call(
      "fail",
      [this.mod.i32.const(index), this.token(message)],
      none,
    );
    spans.set(panic, span);
    return this.mod.block(null, [panic, this.mod.unreachable()]);
  }
}

export function resultType(id: TypeId): Type {
  return id === "void" || id === "never" ? none : valueType(id);
}

export function valueType(id: TypeId): Type {
  switch (id) {
    case "bool":
    case "i32":
      return i32;
    case "i64":
      return binaryen.i64;
    case "f32":
      return binaryen.f32;
    case "f64":
      return binaryen.f64;
    default:
      return eqref;
  }
}
