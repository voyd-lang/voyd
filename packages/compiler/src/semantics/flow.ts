import type { Span } from "../source.js";
import type { Body } from "./body.js";
import type { IR } from "./codegen-view/index.js";
import type { Mask } from "./requirements.js";

export type HandlerWrites = {
  trait: string;
  operation: string;
  writes: ReadonlySet<Span>;
};
export type State = ReadonlyMap<Span, number>;
type Loop = { continues: State[]; breaks: State[] };
type Request = (trait: string, operation: string) => boolean;
/** Operations reachable after a mutable parameter's loan has ended. */
export type ExpiredRequests = Map<Span, Request[]>;
type Prompt = { plans: HandlerWrites[]; mask: Mask; expired?: ExpiredRequests };

/** Versions are local to a path. Narrowing facts refer to declarations,
 * not names, so a shadowed binding can never invalidate the original. */
export class StorageFlow {
  private current = new Map<Span, number>();
  private readonly loops: Loop[] = [];
  private readonly observers: Set<Span>[] = [];
  private handlers: readonly Prompt[] = [];
  preview = false;

  fork({ speculative = false } = {}) {
    const other = new StorageFlow();
    other.restore(this.snapshot());
    other.handlers = speculative
      ? this.handlers.map(({ plans, mask }) => ({ plans, mask }))
      : this.handlers;
    other.preview = this.preview;
    return other;
  }

  /** Track writes on *all* paths, including paths that later return. A handler
   * can be entered on any of them, and resume can transfer control back. */
  observe<T>(check: () => T) {
    const writes = new Set<Span>();
    this.observers.push(writes);
    try {
      return { value: check(), writes };
    } finally {
      this.observers.pop();
    }
  }

  /** An operation can rebind a captured slot before returning its answer.
   * A nested prompt shadows just the operations it implements. Keep the
   * plan arrays live because a generic call can add a new specialization. */
  prompt<T>(prompt: Prompt, check: () => T) {
    if (!prompt.plans.length) return check();
    const saved = this.handlers;
    this.handlers = [...saved, prompt];
    try {
      return check();
    } finally {
      this.handlers = saved;
    }
  }

  affected(requests?: (trait: string, id: string) => boolean) {
    const writes = new Set<Span>();
    const shadowed = new Set<string>();
    const handled = new Set<string>();
    for (let i = this.handlers.length - 1; i >= 0; i--) {
      const { plans, mask } = this.handlers[i]!;
      for (const { trait, operation, writes: targets } of plans) {
        if (handled.has(trait) || shadowed.has(operation)) continue;
        shadowed.add(operation);
        if (targets.size && (!requests || requests(trait, operation)))
          for (const target of targets) writes.add(target);
      }
      // A whole-trait handler also hides concrete specializations which
      // might only be discovered later through dynamic dispatch.
      for (const [trait, ids] of mask) if (ids === "all") handled.add(trait);
    }
    return writes;
  }

  request(requests: Request) {
    if (!this.handlers.length) return;
    for (const { expired } of this.handlers) {
      if (!expired) continue;
      for (const [marker, calls] of expired)
        if (this.version(marker)) calls.push(requests);
    }
    for (const target of this.affected(requests)) this.write(target);
  }

  /** A clause runs at a request, not at the end of its lexical body. */
  enterClause(expired: ExpiredRequests, trait: string, operation: string) {
    for (const [marker, calls] of expired) {
      if (calls.some((request) => request(trait, operation)))
        this.write(marker);
      else this.current.delete(marker);
    }
  }

  version(declaration: Span) {
    return this.current.get(declaration) ?? 0;
  }

  write(declaration: Span) {
    for (const writes of this.observers) writes.add(declaration);
    this.current.set(declaration, this.version(declaration) + 1);
  }

  snapshot(): State {
    return new Map(this.current);
  }
  restore(state: State) {
    this.current = new Map(state);
  }

  /** At a join, forget a refinement if any reachable predecessor changed
   * that storage. Arms ending with return, break or continue join elsewhere. */
  join(entry: State, paths: State[]) {
    this.restore(entry);
    for (const path of paths) {
      for (const [declaration, version] of path) {
        if (version > this.version(declaration))
          this.current.set(declaration, version);
      }
    }
  }
  exit(kind: "break" | "continue") {
    const loop = this.loops.at(-1);
    if (loop)
      (kind === "break" ? loop.breaks : loop.continues).push(this.snapshot());
  }

  iteration(check: () => IR) {
    const loop: Loop = { continues: [], breaks: [] };
    this.loops.push(loop);
    try {
      const code = check();
      if (code.type !== "never") loop.continues.push(this.snapshot());
      return { code, ...loop };
    } finally {
      this.loops.pop();
    }
  }
}

/** A narrowing established before the loop is usable at its head only if
 * every path back to that head preserves it. Probe once when such a mutable
 * binding exists. A test in the loop condition can then refine it afresh. */
export function loopBody(b: Body, check: (body: Body) => IR) {
  const entry = b.flow.snapshot();
  if (
    !b.flow.preview &&
    [...b.locals.keys()].some((name) => {
      const binding = b.local(name)!;
      return (
        binding.value.place &&
        (binding.untilResume ||
          binding.value.callable ||
          binding.value.input ||
          (binding.declared && binding.declared.id !== binding.value.type.id))
      );
    })
  ) {
    const probe = b.world.probe(b);
    probe.flow.preview = true;
    const { continues } = probe.flow.iteration(() => check(probe));
    b.flow.join(entry, continues);
  }
  const { code, breaks, continues } = b.flow.iteration(() => check(b));
  // The condition can itself change storage even if the body never starts.
  b.flow.join(entry, [b.flow.snapshot(), ...breaks, ...continues]);
  return { body: code, canBreak: breaks.length !== 0 };
}
