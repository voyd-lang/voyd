import type { Place, Primitives } from "../contract.js";
import { brand, copy, isShared, none, some, typeOf } from "./core.js";

export const dequePrimitives: Primitives = {
  deque_new: (_ctx, site) => brand(new Deque(8), site.type),
  deque_len: (_ctx, _site, [queue]) => queue.length,
  deque_push_front: (_ctx, _site, [place, item]) => push(place, item, "front"),
  deque_push_back: (_ctx, _site, [place, item]) => push(place, item, "back"),
  deque_pop_front: (_ctx, _site, [place]) => pop(place, "front"),
  deque_pop_back: (_ctx, _site, [place]) => pop(place, "back"),
};

type End = "front" | "back";

/** Ring-buffer indices are logical positions relative to the front.
 * Both ends cost constant time between growth or copy-on-write events. */
export class Deque {
  private readonly entries: unknown[];
  private start = 0;
  length = 0;

  constructor(readonly capacity: number) {
    this.entries = new Array(capacity);
  }

  at(index: number): unknown {
    return this.entries[this.index(index)];
  }

  push(item: unknown, end: End): void {
    if (end === "front") this.start = this.index(-1);
    this.entries[this.index(end === "front" ? 0 : this.length)] = item;
    this.length++;
  }

  pop(end: End): unknown {
    const index = this.index(end === "front" ? 0 : this.length - 1);
    const item = this.entries[index];
    this.entries[index] = undefined;
    this.length--;
    if (end === "front") this.start = this.index(1);
    return item;
  }

  private index(offset: number): number {
    return (this.start + offset) & (this.capacity - 1);
  }
}

function push(place: Place<Deque>, item: unknown, end: End): void {
  const queue = place.get();
  writable(place, queue.length === queue.capacity).push(copy(item), end);
}

function pop(place: Place<Deque>, end: End) {
  if (!place.get().length) return none;
  return some(writable(place, false).pop(end));
}

function writable(place: Place<Deque>, grow: boolean) {
  const queue = place.get();
  if (!grow && !isShared(queue)) return queue;
  const next = brand(new Deque(queue.capacity * (grow ? 2 : 1)), typeOf(queue));
  for (let i = 0; i < queue.length; ++i) next.push(queue.at(i), "back");
  place.set(next);
  return next;
}
