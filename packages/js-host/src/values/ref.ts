import type { Closure, Context, Place, Primitives, Site } from "../contract.js";
import { brand, cell, copy, variant } from "./core.js";

export const refPrimitives: Primitives = {
  ref_new: (_ctx, site, [value]) =>
    brand(new SharedCell(copy(value)), site.type),
  ref_get: (ctx, site, [ref]) => {
    if (ref.locked) return conflict(ctx, site);
    return copy(ref.storage.get());
  },
  ref_update: (ctx, site, [ref, fn]) =>
    update({ ctx, site, ref, fn, fallible: false }),
  ref_try_update: (ctx, site, [ref, fn]) =>
    update({ ctx, site, ref, fn, fallible: true }),
};

export class SharedCell {
  locked = false;
  readonly storage: Place;
  constructor(value: unknown) {
    this.storage = cell(value);
  }
}

function update({
  ctx,
  site,
  ref,
  fn,
  fallible,
}: {
  ctx: Context;
  site: Site;
  ref: SharedCell;
  fn: Closure;
  fallible: boolean;
}): unknown {
  if (ref.locked) {
    return fallible
      ? variant("Err", { error: variant("RefConflict") })
      : conflict(ctx, site);
  }
  ref.locked = true;
  try {
    // A normal return and a panic both keep earlier writes. The host forbids
    // suspending calls in the dynamic extent of invokeSync.
    const value = ctx.invokeSync(fn, [ref.storage]);
    return fallible ? variant("Ok", { value: value ?? null }) : value;
  } finally {
    ref.locked = false;
  }
}

const conflict = (ctx: Context, site: Site): never =>
  ctx.panic(site.span, "Conflicting access during Ref.update");
