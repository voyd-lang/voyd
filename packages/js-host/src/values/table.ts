import type { Context, Metrics, Place, Primitives, Site } from "../contract.js";
import { brand, typeOf, copy, isShared, none, some } from "./core.js";
import { equals, hashKey } from "./equality.js";

export const tablePrimitives: Primitives = {
  dict_new: (ctx, site) => createTable(ctx, site, false),
  dict_len: (_ctx, _site, [table]) => table.size,
  dict_contains: (ctx, _site, [table, key]) => table.index(ctx, key) >= 0,
  dict_get: (ctx, _site, [table, key]) => {
    const index = table.index(ctx, key);
    return index < 0 ? none : some(copy(table.values[index]));
  },
  dict_set: (ctx, _site, [place, key, value]) => {
    insert({ ctx, place, key, value });
  },
  dict_remove: (ctx, _site, [place, key]) => remove(ctx, place, key),
  set_new: (ctx, site) => createTable(ctx, site, true),
  set_len: (_ctx, _site, [table]) => table.size,
  set_contains: (ctx, _site, [table, key]) => table.index(ctx, key) >= 0,
  set_insert: (ctx, _site, [place, key]) => insert({ ctx, place, key }),
  set_remove: (ctx, _site, [place, key]) => remove(ctx, place, key) !== none,
};

type Slots = unknown[] | Int32Array;
type Layout = { key?: string; value?: string; set: boolean };
type TablePlace = Place<Table>;

/** Open addressing. Zero in the hash column is the only empty-slot marker.
 * Deletion shifts the affected probe chain, so there are no tombstones. */
export class Table {
  size = 0;
  readonly hashes: Int32Array;
  readonly keys: Slots;
  readonly values: Slots;
  readonly bytes: number;

  constructor(
    readonly layout: Layout,
    capacity: number,
    metrics?: Metrics,
  ) {
    this.hashes = new Int32Array(capacity);
    this.keys = allocateSlots(layout.key, capacity);
    this.values = layout.set ? [] : allocateSlots(layout.value, capacity);
    this.bytes =
      this.hashes.byteLength + slotBytes(this.keys) + slotBytes(this.values);
    if (metrics) trackAllocation(metrics, this.bytes);
  }

  get mask(): number {
    return this.hashes.length - 1;
  }

  hash(ctx: Context, key: unknown): number {
    return hashKey(ctx, this.layout.key, key) | 0 || 1;
  }

  index(ctx: Context, key: unknown, hash = this.hash(ctx, key)): number {
    let i = hash & this.mask;
    while (this.hashes[i] !== 0) {
      if (
        this.hashes[i] === hash &&
        equals({
          ctx,
          type: this.layout.key,
          left: this.keys[i],
          right: key,
          key: true,
        })
      )
        return i;
      i = (i + 1) & this.mask;
    }
    return -1;
  }

  append(hash: number, key: unknown, value: unknown) {
    let i = hash & this.mask;
    while (this.hashes[i] !== 0) i = (i + 1) & this.mask;
    this.hashes[i] = hash;
    this.keys[i] = key;
    if (!this.layout.set) this.values[i] = value;
    this.size++;
  }

  deleteAt(index: number) {
    let hole = index;
    for (
      let i = (hole + 1) & this.mask;
      this.hashes[i] !== 0;
      i = (i + 1) & this.mask
    ) {
      const start = this.hashes[i] & this.mask;
      if (((hole - start) & this.mask) >= ((i - start) & this.mask)) continue;
      this.hashes[hole] = this.hashes[i];
      this.keys[hole] = this.keys[i];
      if (!this.layout.set) this.values[hole] = this.values[i];
      hole = i;
    }
    this.hashes[hole] = 0;
    this.keys[hole] = undefined;
    if (!this.layout.set) this.values[hole] = undefined;
    this.size--;
  }
}

function createTable(ctx: Context, site: Site, set: boolean): Table {
  const args = ctx.artifact.types[site.type]?.args;
  const key = site.types?.[0] ?? args?.[0];
  const value = site.types?.[1] ?? args?.[1];
  const metrics = ctx.artifact.instrument ? ctx.metrics : undefined;
  return brand(new Table({ key, value, set }, 8, metrics), site.type);
}

function insert({
  ctx,
  place,
  key,
  value,
}: {
  ctx: Context;
  place: TablePlace;
  key: unknown;
  value?: unknown;
}): boolean {
  const source = place.get();
  const hash = source.hash(ctx, key);
  const index = source.index(ctx, key, hash);
  if (index >= 0) {
    if (!source.layout.set)
      writable(ctx, place, false).values[index] = copy(value);
    return false;
  }
  const grow = source.size >= source.hashes.length * 0.75;
  writable(ctx, place, grow).append(hash, copy(key), copy(value));
  return true;
}

function remove(ctx: Context, place: TablePlace, key: unknown) {
  const index = place.get().index(ctx, key);
  if (index < 0) return none;
  const table = writable(ctx, place, false);
  const value = table.values[index];
  table.deleteAt(index);
  return some(value);
}

function writable(ctx: Context, place: TablePlace, grow: boolean): Table {
  const source = place.get();
  const shared = isShared(source);
  if (!grow && !shared) return source;
  const metrics = ctx.artifact.instrument ? ctx.metrics : undefined;
  const capacity = source.hashes.length * (grow ? 2 : 1);
  const target = brand(
    new Table(source.layout, capacity, metrics),
    typeOf(source),
  );
  if (grow) {
    source.hashes.forEach((hash, i) => {
      if (hash) target.append(hash, source.keys[i], source.values[i]);
    });
    if (metrics) metrics.growthEvents++;
  } else {
    // A detach preserves indices. The updating operation may already have
    // found its slot, including in a cluster of colliding custom hashes.
    target.hashes.set(source.hashes);
    copySlots(target.keys, source.keys);
    copySlots(target.values, source.values);
    target.size = source.size;
  }
  if (metrics) {
    metrics.copiedEntries += source.size;
    if (shared) metrics.fullTableCopies++;
    else liveBytes.set(metrics, liveBytes.get(metrics)! - source.bytes);
  }
  place.set(target);
  return target;
}

const allocateSlots = (type: string | undefined, capacity: number): Slots =>
  type === "i32" ? new Int32Array(capacity) : new Array<unknown>(capacity);

const slotBytes = (slots: Slots) =>
  slots instanceof Int32Array ? slots.byteLength : slots.length * 8;

function copySlots(target: Slots, source: Slots) {
  if (target instanceof Int32Array && source instanceof Int32Array) {
    target.set(source);
    return;
  }
  source.forEach((item, i) => {
    target[i] = item;
  });
}

const liveBytes = new WeakMap<Metrics, number>();

function trackAllocation(metrics: Metrics, bytes: number) {
  const live = (liveBytes.get(metrics) ?? 0) + bytes;
  metrics.allocatedBytes += bytes;
  metrics.peakLiveBytes = Math.max(metrics.peakLiveBytes, live);
  liveBytes.set(metrics, live);
}
