import type {
  Context,
  Place,
  Primitive,
  Primitives,
  Site,
} from "../contract.js";
import { brand, copy, isShared, none, some, typeOf } from "./core.js";

export const arrayPrimitives: Primitives = {
  array_new: (_ctx, site) => brand([], site.type),
  array_len: length,
  array_get: get,
  array_set: set,
  array_slice: slice,
  array_push: pushBack,
  array_pop: popBack,
  fixed_new: (_ctx, site, [array]) => brand(array.map(copy), site.type),
  fixed_copy: fixedCopy,
  fixed_get: get,
};

type Args = Parameters<Primitive>[2];
type ArrayPlace = Place<unknown[]>;

function length(_ctx: Context, _site: Site, [array]: Args) {
  return array.length;
}

function get(_ctx: Context, _site: Site, [array, index]: Args) {
  return validIndex(array, index) ? some(copy(array[index])) : none;
}

function set(ctx: Context, site: Site, [place, index, value]: Args) {
  if (!validIndex(place.get(), index))
    return ctx.panic(site.span, "Array index out of bounds");
  writable(place)[index] = copy(value);
}

function pushBack(_ctx: Context, _site: Site, [place, value]: Args) {
  writable(place).push(copy(value));
}

function popBack(_ctx: Context, _site: Site, [place]: Args) {
  if (place.get().length === 0) return none;
  return some(writable(place).pop());
}

function fixedCopy(ctx: Context, site: Site, args: Args) {
  const [dst, { from, from_index: start, to_index: to, count }] = args;
  if (
    start < 0 ||
    to < 0 ||
    count < 0 ||
    start + count > from.length ||
    to + count > dst.length
  ) {
    return ctx.panic(site.span, "FixedArray copy range out of bounds");
  }
  const result = dst.map(copy);
  for (let i = 0; i < count; ++i) result[to + i] = copy(from[start + i]);
  return brand(result, site.type);
}

function slice(ctx: Context, site: Site, [array, range]: Args) {
  const start = range.start ?? 0;
  const end =
    range.end === null ? array.length : range.end + Number(range.inclusive);
  if (start < 0 || end > array.length || start > end) {
    return ctx.panic(site.span, "Array slice out of bounds");
  }
  return brand(array.slice(start, end).map(copy), site.type);
}

function writable(place: ArrayPlace): unknown[] {
  const source = place.get();
  if (!isShared(source)) return source;
  const snapshot = brand(source.map(copy), typeOf(source));
  place.set(snapshot);
  return snapshot;
}

const validIndex = (array: unknown[], index: number) =>
  Number.isInteger(index) && index >= 0 && index < array.length;
