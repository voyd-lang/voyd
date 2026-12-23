import binaryen from "binaryen";
import type {
  FunctionView,
  IR,
  Span,
} from "../semantics/codegen-view/index.js";
import { fail } from "../source.js";
import { resultType, Runtime, valueType } from "./runtime.js";
import { binary, literal, unary } from "./scalar.js";
import type { SourceLocations } from "./source-map.js";

type Expr = binaryen.ExpressionRef;
type Type = binaryen.Type;
type Loop = { next: string; done: string };

export function emitFunction(
  runtime: Runtime,
  fn: FunctionView,
  locations: SourceLocations,
): void {
  const { mod } = runtime;
  const params = fn.params.map(valueType);
  const result = resultType(fn.result);
  const emitter = new FunctionEmitter(runtime, fn);
  const body = emitter.body();
  const symbol = runtime.symbol(fn.id, fn.span);
  const ref = mod.addFunction(
    symbol,
    binaryen.createType([binaryen.externref, ...params]),
    result,
    emitter.locals,
    body,
  );
  locations.attach(ref, emitter.spans);
  mod.addFunctionExport(symbol, fn.id);
  if (!fn.exportNames.length) return;
  const entry = `entry.${symbol}`;
  const args = params.map((type, i) => mod.local.get(i, type));
  const call = mod.return_call(symbol, [runtime.root(), ...args], result);
  const wrapper = mod.addFunction(
    entry,
    binaryen.createType(params),
    result,
    [],
    call,
  );
  locations.attach(wrapper, new Map([[call, fn.span]]));
  for (const name of fn.exportNames) mod.addFunctionExport(entry, name);
}

class FunctionEmitter {
  readonly spans = new Map<Expr, Span>();
  readonly locals: Type[];
  readonly mod: binaryen.Module;
  readonly runtime: Runtime;
  private readonly fn: FunctionView;
  private readonly loops: Loop[] = [];
  private recursive = false;
  private nextLabel = 0;

  constructor(runtime: Runtime, fn: FunctionView) {
    this.runtime = runtime;
    this.mod = runtime.mod;
    this.fn = fn;
    this.locals = fn.locals.map(valueType);
  }

  body(): Expr {
    const result = this.expression(this.fn.body, true);
    const body = this.recursive ? this.mod.loop("recur", result) : result;
    if (!this.runtime.artifact.instrument) return body;
    return this.sequence([this.runtime.frame("enter"), this.leave(body)]);
  }

  temporary(type: Type): number {
    return this.fn.params.length + this.locals.push(type);
  }

  sequence(items: Expr[]): Expr {
    if (!items.length) return this.mod.nop();
    if (items.length === 1) return items[0]!;
    return this.mod.block(
      null,
      items,
      binaryen.getExpressionType(items[items.length - 1]!),
    );
  }

  private expression(node: IR, tail = false): Expr {
    const value = this.lower(node, tail);
    // A Wasm call returning no values still has a normal successor. A Voyd
    // never-typed call must be usable even in a value-producing branch.
    const result =
      node.type === "never" &&
      binaryen.getExpressionType(value) !== binaryen.unreachable
        ? this.sequence([this.discard(value), this.mod.unreachable()])
        : value;
    // Keep the most precise location when a one-item block or no-op
    // conversion shares an expression with its child.
    if (!this.spans.has(result)) this.spans.set(result, node.span);
    return node.type === "void" ? this.discard(result) : result;
  }

  private lower(node: IR, tail: boolean): Expr {
    const { mod, runtime } = this;
    switch (node.kind) {
      case "literal": {
        if (typeof node.value === "string") {
          return runtime.string(node.span, node.value);
        }
        return literal(mod, node);
      }
      case "get":
        return mod.local.get(node.slot + 1, this.slotType(node.slot));
      case "set": {
        const value = this.operand(node.value);
        return node.type === "void"
          ? mod.local.set(node.slot + 1, value)
          : mod.local.tee(node.slot + 1, value, this.slotType(node.slot));
      }
      case "block":
        return this.block(node.items, tail);
      case "if": {
        const branch = (part: IR) => {
          const result = this.expression(part, tail);
          return node.type === "void" ? this.discard(result) : result;
        };
        return mod.if(
          this.expression(node.condition),
          branch(node.yes),
          branch(node.no),
        );
      }
      case "while":
        return this.loop(node);
      case "break":
      case "continue": {
        const loop = this.loops.at(-1);
        if (!loop) fail(node.span, `${node.kind} outside loop`, "emit.loop");
        return mod.br(node.kind === "break" ? loop.done : loop.next);
      }
      case "return": {
        const result = this.leave(this.expression(node.value, true));
        if (binaryen.getExpressionType(result) === binaryen.unreachable)
          return result;
        return this.fn.result === "void"
          ? this.sequence([this.discard(result), mod.return()])
          : mod.return(result);
      }
      case "binary": {
        const shortCircuit = node.op === "and" || node.op === "or";
        return binary(this, node, [
          this.expression(node.left),
          this.expression(node.right, tail && shortCircuit),
        ]);
      }
      case "unary":
        return unary(this, node, this.expression(node.value));
      case "call":
        return this.call(node, tail);
      case "runtime": {
        if (node.op === "panic")
          return this.panic(node.span, node.data?.name ?? "panic");
        return this.primitive(node);
      }
    }
  }

  panic(span: Span, message: string): Expr {
    return this.runtime.panic(span, message, this.spans);
  }

  private primitive(node: Extract<IR, { kind: "runtime" }>): Expr {
    return this.runtime.invoke({
      op: node.op,
      spans: this.spans,
      intrinsic: node.intrinsic,
      site: {
        ...node.data,
        span: node.span,
        type: node.type,
        inputs: node.args.map((item) => item.type),
      },
      values: node.args.map((item) => this.expression(item)),
      reserveLocal: (type) => this.temporary(type),
    });
  }

  private block(items: IR[], tail: boolean): Expr {
    let last = items.length - 1;
    // Unit literals at the end of a void body require no work after a call.
    if (tail && this.fn.result === "void") {
      while (items[last]?.kind === "literal" && items[last]?.type === "void")
        last--;
    }
    return this.sequence(
      items.map((item, i) => {
        const result = this.expression(item, tail && i === last);
        return i === items.length - 1 ? result : this.discard(result);
      }),
    );
  }

  private operand(node: IR): Expr {
    const result = this.expression(node);
    return node.type === "void"
      ? this.sequence([result, this.mod.ref.null(binaryen.externref)])
      : result;
  }

  private discard(value: Expr): Expr {
    const type = binaryen.getExpressionType(value);
    return type === binaryen.none || type === binaryen.unreachable
      ? value
      : this.mod.drop(value);
  }

  private slotType(slot: number): Type {
    const id =
      this.fn.params[slot] ?? this.fn.locals[slot - this.fn.params.length];
    if (id === undefined)
      throw new Error(`Missing slot ${slot} of ${this.fn.id}`);
    return valueType(id);
  }

  private loop(node: Extract<IR, { kind: "while" }>): Expr {
    const { mod } = this;
    const id = this.nextLabel++;
    const labels = { next: `next.${id}`, done: `done.${id}` };
    this.loops.push(labels);
    const condition = this.expression(node.condition);
    const body = this.discard(this.expression(node.body));
    this.loops.pop();
    return mod.block(labels.done, [
      mod.loop(
        labels.next,
        this.sequence([
          mod.br_if(labels.done, mod.i32.eqz(condition)),
          body,
          mod.br(labels.next),
        ]),
      ),
    ]);
  }

  private call(node: Extract<IR, { kind: "call" }>, tail: boolean): Expr {
    const { mod, runtime } = this;
    const symbol = runtime.symbol(node.target, node.span);
    const target = runtime.artifact.functions[node.target];
    if (node.args.length !== target.params.length) {
      fail(node.span, `Invalid call arity for ${symbol}`, "emit.target");
    }
    const args = node.args.map((arg) => this.operand(arg));
    const result = resultType(target.result);
    if (!tail || result !== resultType(this.fn.result)) {
      return mod.call(symbol, [runtime.context(), ...args], result);
    }
    if (!runtime.artifact.instrument && node.target !== this.fn.id) {
      return mod.return_call(symbol, [runtime.context(), ...args], result);
    }
    // Evaluate operands before overwriting parameters or popping the caller.
    // Calls inside the operands can themselves wait, return early, or panic.
    const staged = target.params
      .map(valueType)
      .map((type) => ({ type, slot: this.temporary(type) }));
    const save = args.map((arg, i) => mod.local.set(staged[i]!.slot, arg));
    const load = staged.map(({ type, slot }) => mod.local.get(slot, type));
    if (node.target === this.fn.id) {
      this.recursive = true;
      return this.sequence([
        ...save,
        ...load.map((value, i) => mod.local.set(i + 1, value)),
        mod.br("recur"),
      ]);
    }
    return this.sequence([
      ...save,
      runtime.frame("leave"),
      mod.return_call(symbol, [runtime.context(), ...load], result),
    ]);
  }

  private leave(value: Expr): Expr {
    const { runtime, mod } = this;
    if (!runtime.artifact.instrument) return value;
    const type = binaryen.getExpressionType(value);
    if (type === binaryen.unreachable) return value;
    const leave = runtime.frame("leave");
    if (type === binaryen.none) return this.sequence([value, leave]);
    const slot = this.temporary(type);
    return this.sequence([
      mod.local.set(slot, value),
      leave,
      mod.local.get(slot, type),
    ]);
  }
}
