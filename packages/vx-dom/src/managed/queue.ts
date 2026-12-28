import type { Control, Delivery } from "./frame.js";

type ControlOptions = { lossy?: string; edit?: Element };
type Item = { event: Delivery["event"] } & ControlOptions;
type Waiter = (delivery: Delivery) => void;

/** One reader. Acknowledgements advance only past frames that no remaining
 * control can reference. Task completions do not pin a decoder table. */
export function createQueue(capacity: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError("Expected a positive VX queue capacity");
  const entries: Item[] = [];
  const idle = new Set<() => void>();
  let current = 0;
  let reader: Waiter | undefined;
  let closed = false;
  let highWaterMark = 0;
  const retained = new Set<number>();
  const pending = new Map<number, number>();
  // Never coalesce edits. A redraw for an earlier message must leave each
  // field alone until the owner has received its newest native edit.
  const edits = new Map<Element, Item>();

  const remove = (item: Item) => {
    const { event } = item;
    if (event.$variant !== "Control") return false;
    if (item.edit && edits.get(item.edit) === item) edits.delete(item.edit);
    const count = (pending.get(event.frame) ?? 1) - 1;
    if (count) pending.set(event.frame, count);
    else pending.delete(event.frame);
    return !count && event.frame !== current;
  };
  const flush = () => {
    if (!reader || !entries.length) return;
    const resume = reader;
    reader = undefined;
    const item = entries.shift()!;
    const last = remove(item);
    const { event } = item;
    if (last && event.$variant === "Control") retained.delete(event.frame);
    resume({ event, last });
  };
  const drain = () => {
    for (const resolve of idle) resolve();
    idle.clear();
  };
  const enqueue = (item: Item) => {
    if (closed) return;
    if (item.lossy) {
      const old = entries.findIndex((entry) => entry.lossy === item.lossy);
      if (old >= 0) remove(entries.splice(old, 1)[0]);
    }
    if (entries.length >= capacity)
      throw new RangeError("VX event queue overflow");
    if (item.event.$variant === "Control") {
      const { frame } = item.event;
      pending.set(frame, (pending.get(frame) ?? 0) + 1);
      if (item.edit) edits.set(item.edit, item);
    }
    entries.push(item);
    highWaterMark = Math.max(highWaterMark, entries.length);
    flush();
  };

  return {
    present(id: number) {
      current = id;
      retained.add(id);
    },
    acknowledge() {
      const retired: number[] = [];
      for (const frame of retained) {
        if (frame !== current && !pending.has(frame)) {
          retained.delete(frame);
          retired.push(frame);
        }
      }
      return retired;
    },
    control(event: Omit<Control, "$variant">, options?: ControlOptions) {
      enqueue({ event: { $variant: "Control", ...event }, ...options });
    },
    pendingEdit: (control: Element) => edits.has(control),
    ready(token: number) {
      enqueue({ event: { $variant: "Ready", token } });
    },
    receive(): Promise<Delivery> {
      if (reader || !current || closed) throw new Error("Invalid VX receive");
      return new Promise((resolve) => {
        reader = resolve;
        if (entries.length) flush();
        else drain();
      });
    },
    idle(): Promise<void> {
      return closed || reader
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            idle.add(resolve);
          });
    },
    close() {
      if (closed) return;
      closed = true;
      entries.length = 0;
      reader?.({ last: true, event: { $variant: "Stop" } });
      reader = undefined;
      retained.clear();
      pending.clear();
      edits.clear();
      drain();
    },
    stats: () => ({
      frame: current,
      queued: entries.length,
      highWaterMark,
      retainedFrames: retained.size,
    }),
  };
}

export type Queue = ReturnType<typeof createQueue>;

/** Waiters are cancellable even when their frame was never committed. */
export function createBarrier() {
  let released = 0;
  let closed = false;
  const waiting = new Map<() => void, number>();
  return {
    wait(frame: number, signal: AbortSignal) {
      if (closed || signal.aborted || frame <= released) return;
      return new Promise<void>((resolve) => {
        const finish = () => {
          signal.removeEventListener("abort", finish);
          waiting.delete(finish);
          resolve();
        };
        waiting.set(finish, frame);
        signal.addEventListener("abort", finish, { once: true });
      });
    },
    release(frame: number) {
      if (frame <= released) throw new Error("VX frame already released");
      released = frame;
      for (const [finish, id] of waiting) if (id <= frame) finish();
    },
    close() {
      closed = true;
      for (const finish of waiting.keys()) finish();
    },
  };
}
