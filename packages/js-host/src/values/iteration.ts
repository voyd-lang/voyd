import type {
  Context,
  Place,
  Primitive,
  Primitives,
  Site,
} from "../contract.js";
import { copy, none, record, some, typeOf, type ValueRecord } from "./core.js";
import { Deque } from "./deque.js";
import { Table } from "./table.js";

export const iterationPrimitives: Primitives = {
  iter: makeCursor,
  next: (_ctx, _site, [place]) => next(place),
};

type Integer = number | bigint;
type Range = { start: Integer; end: Integer; inclusive: boolean };
type Cursor = ValueRecord & {
  source: unknown[] | Deque | Table | Range;
  index: Integer;
  itemType: string;
  done: boolean;
};

function makeCursor(
  ctx: Context,
  site: Site,
  [source]: Parameters<Primitive>[2],
) {
  const itemType = ctx.artifact.types[site.type]?.args?.[0];
  const range =
    !Array.isArray(source) &&
    !(source instanceof Table) &&
    !(source instanceof Deque);
  if (range && (source.start == null || source.end == null)) {
    return ctx.panic(site.span, "Iteration requires both range bounds");
  }
  return record(site.type, {
    source: copy(source),
    index: range ? source.start : 0,
    itemType,
    done: false,
  });
}

function next(place: Place<Cursor>) {
  const cursor = place.get();
  if (cursor.done) return none;
  const { source, index } = cursor;
  if (source instanceof Table) {
    let slot = Number(index);
    while (slot < source.hashes.length && !source.hashes[slot]) slot++;
    if (slot === source.hashes.length) return none;
    advance(place, slot + 1);
    const key = copy(source.keys[slot]);
    return some(
      source.layout.set
        ? key
        : record(cursor.itemType, {
            key,
            value: copy(source.values[slot]),
          }),
    );
  }
  if (Array.isArray(source) || source instanceof Deque) {
    if (index >= source.length) return none;
    advance(place, Number(index) + 1);
    return some(copy(source.at(Number(index))));
  }
  if (index > source.end || (!source.inclusive && index === source.end))
    return none;
  // Equality is checked before advancing. An inclusive maximal endpoint must
  // never require representing max + 1, even in an intermediate slot.
  if (index === source.end) advance(place, index, true);
  else advance(place, typeof index === "bigint" ? index + 1n : index + 1);
  return some(index);
}

function advance(place: Place<Cursor>, index: Integer, done = false) {
  const cursor = place.get();
  place.set(record(typeOf(cursor), { ...cursor, index, done }));
}
