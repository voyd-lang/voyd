import type {
  FunctionView,
  IR,
  Span,
  TypeId,
} from "../../semantics/codegen-view/index.js";
import { computeLiveSlots } from "./flow-liveness.js";

/** A slot is numbered exactly as in the codegen view, parameters first.
 * Each suspend has a unique successor. The continuation saves that block's
 * live inputs except for the slot supplied by resumption itself. */
export type Flow = { entry: number; blocks: FlowBlock[]; locals: TypeId[] };
export type FlowBlock = { items: IR[]; exit: FlowExit; live: number[] };
export type FlowExit =
  | { kind: "jump"; to: number }
  | { kind: "branch"; condition: IR; yes: number; no: number }
  | { kind: "return"; value: IR }
  | { kind: "suspend"; call: Call; next: number; slot: number | null }
  | { kind: "tail"; call: Call };

type Call = Extract<IR, { kind: "call" | "runtime" }>;
type Destination = { slot: number; span: Span } | "drop" | "return";
type OpenBlock = { id: number; items: IR[] };
type Loop = { next: number; done: number };

/** Split only at control transfers and local writes. The scalar emitter can
 * still consume whole expression trees. In particular, an operand to the
 * left of a wait must run before it and must never be replayed. */
export function planFlow(
  fn: FunctionView,
  suspends: (node: IR) => boolean,
): Flow {
  const flow = new Planner(fn, suspends).build();
  computeLiveSlots(flow.blocks);
  return flow;
}

class Planner {
  private readonly blocks: FlowBlock[] = [];
  private readonly locals: TypeId[];
  private readonly loops: Loop[] = [];
  private readonly inlineable = new WeakMap<IR, boolean>();
  private nextId = 0;
  private current?: OpenBlock;

  constructor(
    private readonly fn: FunctionView,
    private readonly suspends: (node: IR) => boolean,
  ) {
    this.locals = [...fn.locals];
  }

  build(): Flow {
    const entry = this.open();
    this.current = entry;
    this.emit(this.fn.body, "return");
    return { entry: entry.id, blocks: this.blocks, locals: this.locals };
  }

  private open(): OpenBlock {
    return { id: this.nextId++, items: [] };
  }

  private end(exit: FlowExit) {
    const block = this.current!;
    this.blocks[block.id] = { items: block.items, exit, live: [] };
    this.current = undefined;
  }

  private emit(node: IR, dest: Destination): void {
    if (!this.current) return;
    switch (node.kind) {
      case "block":
        return this.block(node, dest);
      case "if":
        return this.branch(node, dest);
      case "while":
        return this.loop(node, dest);
      case "break":
      case "continue": {
        const loop = this.loops.at(-1);
        if (!loop)
          throw new Error(node.kind + " outside loop in " + this.fn.id);
        return this.end({
          kind: "jump",
          to: node.kind === "break" ? loop.done : loop.next,
        });
      }
      case "return":
        return this.emit(node.value, "return");
      case "set":
        this.emit(node.value, { slot: node.slot, span: node.span });
        return this.put(
          node.type === "void" ? unit(node.span) : read(node, node.slot),
          dest,
        );
      case "call":
      case "runtime": {
        const args = this.operands(node.args);
        if (!this.current) return;
        const call = { ...node, args };
        return this.suspends(node)
          ? this.suspend(call, dest)
          : this.put(call, dest);
      }
      case "binary":
        return this.binary(node, dest);
      case "unary":
        return this.put({ ...node, value: this.operand(node.value) }, dest);
      case "literal":
      case "get":
        return this.put(node, dest);
    }
  }

  private binary(node: Extract<IR, { kind: "binary" }>, dest: Destination) {
    const { op, span } = node;
    if ((op === "and" || op === "or") && !this.inline(node.right)) {
      const or = op === "or";
      const stop: IR = { kind: "literal", span, type: "bool", value: or };
      return this.branch(
        {
          condition: node.left,
          yes: or ? stop : node.right,
          no: or ? node.right : stop,
        },
        dest,
      );
    }
    const [left, right] = this.operands([node.left, node.right]);
    this.put({ ...node, left, right }, dest);
  }

  private block(node: Extract<IR, { kind: "block" }>, dest: Destination) {
    const { items } = node;
    let last = items.length - 1;
    if (dest === "return" && this.fn.result === "void") {
      while (items[last]?.kind === "literal" && items[last]?.type === "void")
        last--;
    }
    for (let i = 0; this.current && i < last; ++i) this.emit(items[i], "drop");
    this.emit(items[last] ?? unit(node.span), dest);
  }

  private branch(
    { condition, yes, no }: { condition: IR; yes: IR; no: IR },
    dest: Destination,
  ) {
    const test = this.operand(condition);
    if (!this.current) return;
    const left = this.open();
    const right = this.open();
    this.end({ kind: "branch", condition: test, yes: left.id, no: right.id });
    let join: OpenBlock | undefined;
    for (const [arm, value] of [
      [left, yes],
      [right, no],
    ] as const) {
      this.current = arm;
      this.emit(value, dest);
      if (!this.current) continue;
      join ??= this.open();
      this.end({ kind: "jump", to: join.id });
    }
    this.current = join;
  }

  private loop(node: Extract<IR, { kind: "while" }>, dest: Destination) {
    const head = this.open();
    this.end({ kind: "jump", to: head.id });
    this.current = head;
    const condition = this.operand(node.condition);
    if (!this.current) return;
    const body = this.open();
    const done = this.open();
    this.end({ kind: "branch", condition, yes: body.id, no: done.id });
    this.loops.push({ next: head.id, done: done.id });
    this.current = body;
    this.emit(node.body, "drop");
    if (this.current) this.end({ kind: "jump", to: head.id });
    this.loops.pop();
    this.current = done;
    // The false edge of an unconditional loop has no value of the
    // enclosing function's type. Preserve the source's unreachable type.
    const result: IR =
      node.type === "never"
        ? { kind: "block", type: "never", span: node.span, items: [] }
        : unit(node.span);
    this.put(result, dest);
  }

  private suspend(call: Call, dest: Destination) {
    const discard =
      call.type !== "void" && this.destinationType(dest) === "void";
    if (call.type === "never" || (dest === "return" && !discard)) {
      return this.end({ kind: "tail", call });
    }
    const next = this.open();
    const slot =
      typeof dest === "object" && !discard && call.type !== "void"
        ? dest.slot
        : null;
    this.end({ kind: "suspend", call, next: next.id, slot });
    this.current = next;
    if (slot === null) this.put(unit(call.span), dest);
  }

  private put(value: IR, dest: Destination) {
    if (!this.current) return;
    if (value.type === "never") return this.end({ kind: "return", value });
    if (dest === "drop") {
      if (value.kind !== "get" && value.kind !== "literal")
        this.current.items.push(value);
      return;
    }
    if (value.type !== "void" && this.destinationType(dest) === "void") {
      this.put(value, "drop");
      value = unit(value.span);
    }
    if (dest === "return") return this.end({ kind: "return", value });
    this.current.items.push({
      kind: "set",
      type: "void",
      slot: dest.slot,
      value,
      span: dest.span,
    });
  }

  private destinationType(dest: Destination) {
    if (dest === "drop") return;
    if (dest === "return") return this.fn.result;
    return (
      this.fn.params[dest.slot] ??
      this.locals[dest.slot - this.fn.params.length]
    );
  }

  private operands(nodes: IR[]): IR[] {
    // Evaluate everything before the final split, including mutable slot
    // reads. A later argument can overwrite the very same local.
    const last = nodes.findLastIndex((node) => !this.inline(node));
    if (last < 0) return nodes;
    return nodes.map((node, i) => this.operand(node, i < last));
  }

  private operand(node: IR, stage = false): IR {
    if (
      !this.current ||
      node.kind === "literal" ||
      (!stage && this.inline(node))
    )
      return node;
    if (node.type === "void" || node.type === "never") {
      this.emit(node, "drop");
      return unit(node.span);
    }
    const slot = this.fn.params.length + this.locals.push(node.type) - 1;
    this.emit(node, { slot, span: node.span });
    return read(node, slot);
  }

  private inline(node: IR): boolean {
    const known = this.inlineable.get(node);
    if (known !== undefined) return known;
    const value = node.type !== "never" && this.canInline(node);
    this.inlineable.set(node, value);
    return value;
  }

  private canInline(node: IR): boolean {
    switch (node.kind) {
      case "literal":
      case "get":
        return true;
      case "unary":
        return this.inline(node.value);
      case "binary":
        return this.inline(node.left) && this.inline(node.right);
      case "call":
      case "runtime":
        return (
          !this.suspends(node) && node.args.every((arg) => this.inline(arg))
        );
      default:
        return false;
    }
  }
}

const unit = (span: Span): IR => ({
  kind: "literal",
  span,
  type: "void",
  value: null,
});
const read = ({ type, span }: IR, slot: number): IR => ({
  kind: "get",
  slot,
  type,
  span,
});
