import type { Span } from "../source.js";
import type { Body } from "./body.js";
import type { IR } from "./codegen-view/index.js";

export type HandlerWrites = {
  trait: string;
  operation: string;
  writes: ReadonlySet<Span>;
};
export type State = ReadonlyMap<Span, number>;
type Loop = { continues: State[]; breaks: State[] };

/** Versions are local to a path. Narrowing facts refer to declarations,
 * not names, so a shadowed binding can never invalidate the original. */
export class StorageFlow {
  private current = new Map<Span, number>();
  private readonly loops: Loop[] = [];
  private readonly observers: Set<Span>[] = [];
  private handlers: ReadonlyMap<string, HandlerWrites> = new Map();
  preview = false;

  fork() {
    const other = new StorageFlow();
    other.restore(this.snapshot());
    other.handlers = this.handlers;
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
   * A nested prompt shadows just the operations it implements. */
  prompt<T>(effects: HandlerWrites[], check: () => T) {
    const saved = this.handlers;
    if (!saved.size && !effects.some((effect) => effect.writes.size))
      return check();
    const active = new Map(saved);
    for (const effect of effects) active.set(effect.operation, effect);
    this.handlers = active;
    try {
      return check();
    } finally {
      this.handlers = saved;
    }
  }

  affected(requests?: (trait: string, id: string) => boolean) {
    const writes = new Set<Span>();
    for (const {
      trait,
      operation,
      writes: targets,
    } of this.handlers.values()) {
      if (!requests || requests(trait, operation))
        for (const target of targets) writes.add(target);
    }
    return writes;
  }

  request(requests: (trait: string, id: string) => boolean) {
    if (!this.handlers.size) return;
    for (const target of this.affected(requests)) this.write(target);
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
export function loopBody(b: Body, check: (body: Body) => IR): IR {
  const entry = b.flow.snapshot();
  if (
    !b.flow.preview &&
    [...b.locals.keys()].some((name) => {
      const binding = b.local(name)!;
      return (
        binding.value.place &&
        binding.declared &&
        binding.declared.id !== binding.value.type.id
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
  return code;
}
