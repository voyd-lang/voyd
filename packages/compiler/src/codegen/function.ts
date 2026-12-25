import binaryen from "binaryen";
import type {
  FunctionView,
  IR,
  Span,
} from "../semantics/codegen-view/index.js";
import { fail } from "../source.js";
import type { AggregateSignature } from "./aggregates.js";
import {
  aggregateOperation,
  aggregateParameter,
  expandArgument,
} from "./aggregate-values.js";
import { resultType, Runtime, valueType } from "./runtime.js";
import { binary, literal, unary } from "./scalar.js";
import { planByteViews, type ByteViews } from "./byte-views.js";
import { collectionOperation } from "./collection-ops.js";
import { directOperation, directTagChain } from "./direct-ops.js";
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
  const emitter = new FunctionEmitter(runtime, fn);
  const body = emitter.body();
  const symbol = runtime.symbol(fn.id, fn.span);
  const ref = mod.addFunction(
    symbol,
    binaryen.createType(emitter.params),
    emitter.result,
    emitter.locals,
    body,
  );
  locations.attach(ref, emitter.spans);
  for (const name of runtime.program.exportNames(fn))
    mod.addFunctionExport(symbol, name);
}

export class FunctionEmitter {
  readonly spans = new Map<Expr, Span>();
  readonly params: Type[];
  readonly result: Type;
  readonly locals: Type[];
  readonly mod: binaryen.Module;
  readonly runtime: Runtime;
  readonly byteViews?: ByteViews;
  private readonly fn: FunctionView;
  private readonly signature?: AggregateSignature;
  private readonly loops: Loop[] = [];
  private recursive = false;
  private nextLabel = 0;

  constructor(
    runtime: Runtime,
    fn: FunctionView,
    private readonly prefix = 0,
  ) {
    this.runtime = runtime;
    this.mod = runtime.mod;
    this.fn = fn;
    this.signature = runtime.program.aggregates?.signatures.get(fn.id);
    this.params = this.signature?.params ?? fn.params.map(valueType);
    this.result = this.signature?.result ?? resultType(fn.result);
    // Only ordinary optimized bodies have an aggregate signature. A
    // continuation must save and restore the original reference slots.
    if (this.signature) this.byteViews = planByteViews(fn, this.mod);
    this.locals = fn.locals.map((_, i) => this.slotType(fn.params.length + i));
  }

  body(): Expr {
    const result = this.expression(this.fn.body, true);
    const body = this.recursive ? this.mod.loop("recur", result) : result;
    if (!this.runtime.artifact.instrument) return body;
    return this.sequence([this.runtime.frame("enter"), this.leave(body)]);
  }

  temporary(type: Type): number {
    return this.prefix + this.params.length + this.locals.push(type) - 1;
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

  expression(node: IR, tail = false): Expr {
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
          return runtime.literal(node.value);
        }
        return literal(mod, node);
      }
      case "get": {
        const slot = this.slotIndex(node.slot);
        const aggregate = this.signature?.slots[node.slot]?.aggregate;
        if (aggregate && node.slot < this.fn.params.length)
          return aggregateParameter(mod, slot, aggregate);
        return mod.local.get(slot, this.slotType(node.slot));
      }
      case "set": {
        const value = this.operand(node.value);
        const slot = this.slotIndex(node.slot);
        const type = this.slotType(node.slot);
        if (this.byteViews?.slots.has(node.slot))
          return mod.local.set(slot, mod.call("bytes.view", [value], type));
        const store = (rhs: Expr) =>
          node.type === "void"
            ? mod.local.set(slot, rhs)
            : mod.local.tee(slot, rhs, type);
        const shape = this.signature?.slots[node.slot]?.aggregate;
        if (!shape || shape.fields.length === 1) return store(value);
        // Tuple lowering can write a lane while a later lane still reads
        // the old record. Evaluate the whole RHS into a distinct location.
        const snapshot = this.temporary(type);
        return this.sequence([
          mod.local.set(snapshot, value),
          store(mod.local.get(snapshot, type)),
        ]);
      }
      case "block":
        return this.block(node.items, tail);
      case "if": {
        const branch = (part: IR) => {
          const result = this.expression(part, tail);
          return node.type === "void" ? this.discard(result) : result;
        };
        if (this.signature && node.no.kind === "if") {
          const chain = directTagChain(this, node, branch);
          if (chain !== undefined) return chain;
        }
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
      case "runtime": {
        if (this.signature) {
          const value = aggregateOperation(this, node);
          if (value !== undefined) return value;
        }
        if (node.kind === "call") return this.call(node, tail);
        if (node.op === "panic")
          return this.panic(node.span, node.data?.name ?? "panic");
        return this.primitive(node);
      }
    }
  }

  panic(span: Span, message: string): Expr {
    return this.runtime.panic(span, message, this.spans);
  }

  arguments(node: Extract<IR, { kind: "runtime" }>): Expr {
    return this.runtime.pack(
      node.args.map((arg) => this.runtime.box(arg.type, this.expression(arg))),
      (type) => this.temporary(type),
    );
  }

  private primitive(node: Extract<IR, { kind: "runtime" }>): Expr {
    if (this.runtime.program.optimize) {
      const fast =
        directOperation(this, node) ?? collectionOperation(this, node);
      if (fast !== undefined) return fast;
    }
    return this.runtime.invoke(node, this.arguments(node), this.spans);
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

  operand(node: IR): Expr {
    const result = this.expression(node);
    return node.type === "void"
      ? this.sequence([result, this.mod.ref.null(binaryen.eqref)])
      : result;
  }

  discard(value: Expr): Expr {
    const type = binaryen.getExpressionType(value);
    return type === binaryen.none || type === binaryen.unreachable
      ? value
      : this.mod.drop(value);
  }

  private slotIndex(slot: number) {
    return (this.signature?.slots[slot]?.index ?? slot) + this.prefix;
  }

  private slotType(slot: number): Type {
    if (this.byteViews?.slots.has(slot)) return this.byteViews.type;
    const id =
      this.fn.params[slot] ?? this.fn.locals[slot - this.fn.params.length];
    if (id === undefined)
      throw new Error(`Missing slot ${slot} of ${this.fn.id}`);
    return this.signature?.slots[slot]?.aggregate?.wasm ?? valueType(id);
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
    const signature = runtime.program.aggregates?.signatures.get(node.target);
    const args = node.args.flatMap((arg, i) =>
      expandArgument(this, arg, signature?.slots[i]?.aggregate),
    );
    const result = signature?.result ?? resultType(target.result);
    if (!tail || result !== this.result) {
      return mod.call(symbol, args, result);
    }
    if (!runtime.artifact.instrument && node.target !== this.fn.id) {
      return mod.return_call(symbol, args, result);
    }
    // Evaluate operands before overwriting parameters or popping the caller.
    // Calls inside the operands can themselves wait, return early, or panic.
    const staged = (signature?.params ?? target.params.map(valueType)).map(
      (type) => ({ type, slot: this.temporary(type) }),
    );
    const save = args.map((arg, i) => mod.local.set(staged[i]!.slot, arg));
    const load = staged.map(({ type, slot }) => mod.local.get(slot, type));
    if (node.target === this.fn.id) {
      this.recursive = true;
      return this.sequence([
        ...save,
        ...load.map((value, i) => mod.local.set(i + this.prefix, value)),
        mod.br("recur"),
      ]);
    }
    return this.sequence([
      ...save,
      runtime.frame("leave"),
      mod.return_call(symbol, load, result),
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
