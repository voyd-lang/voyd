// This probe is intentionally limited to the two closed, numeric schemas
// in server.voyd. The handler and catalog remain inside the original module.
import assert from "node:assert/strict";
import { brand, record as dto, typeOf } from "@voyd-lang/js-host/values.js";

export async function specialize(route, quotes) {
  const { ctx, fn, request, signature } = route;
  const { bridge, exports: w } = ctx.machine;
  assert.equal(fn.captures.length, 1);
  const target = bridge.token(fn.target);
  const captured = bridge.pack(fn.captures[0], signature.params[0]);
  const [sample] = await request.decode(ctx, {
    params: new Map([["id", "7"]]),
    query: new URLSearchParams(quotes ? "zone=2&member=true" : ""),
  });
  const result = ctx.invoke(fn, [sample]);
  assert.deepEqual(Object.keys(result), ["value", "status"]);
  assert.deepEqual(
    Object.keys(result.value),
    quotes
      ? ["items", "subtotal", "discount", "tax", "shipping", "total"]
      : ["id", "price", "stock"],
  );
  const box = w["$box.i32"],
    unbox = w["$unbox.i32"];
  const params = record(sample.params, ["id"]);
  const query = quotes ? record(sample.query, ["zone", "member"]) : null;
  const input = record(sample, quotes ? ["params", "query"] : ["params"]);

  function record(example, fields) {
    const tag = bridge.token(typeOf(example));
    const keys = w.$vec(fields.length);
    fields.forEach((name, i) => w.$put(keys, i, box(bridge.token(name))));
    return (a, b) => {
      const values = w.$vec(fields.length);
      w.$put(values, 0, a);
      if (fields.length === 2) w.$put(values, 1, b);
      return w.$record(tag, keys, values);
    };
  }

  function pack(id, zone, member) {
    const args = w.$vec(2);
    w.$put(args, 0, captured);
    const path = params(box(id));
    w.$put(
      args,
      1,
      quotes
        ? input(path, query(box(zone), w["$box.bool"](+member)))
        : input(path),
    );
    return args;
  }

  function unpack(ref) {
    const wrapper = w.$values(ref);
    const status = unbox(w.$at(wrapper, 1));
    const data = w.$values(w.$at(wrapper, 0));
    const get = (i) => unbox(w.$at(data, i));
    const value = quotes
      ? {
          items: get(0),
          subtotal: get(1),
          discount: get(2),
          tax: get(3),
          shipping: get(4),
          total: get(5),
        }
      : { id: get(0), price: get(1), stock: get(2) };
    return { status, value };
  }
  // No adapters, suspension or effects are possible on these two handlers.
  assert.equal(ctx.machine.bindings, undefined);
  function invoke(id, zone, member) {
    const outcome = ctx.machine.enter(
      ctx,
      "$apply",
      target,
      pack(id, zone, member),
    );
    return unpack(outcome);
  }
  // Same scalar validation and JSON output as the specialized prototype,
  // with the ordinary invocation, record packing and unpacking still active.
  function generic(id, zone, member) {
    const fields = { params: dto(typeOf(sample.params), { id }) };
    if (quotes) fields.query = dto(typeOf(sample.query), { zone, member });
    return ctx.invoke(fn, [dto(typeOf(sample), fields)]);
  }
  function typed(request) {
    const { status, value } = invoke(
      request.params.id,
      request.query?.zone,
      request.query?.member,
    );
    return brand(
      { value: brand(value, typeOf(result.value)), status },
      typeOf(result),
    );
  }
  return { invoke, generic, typed };
}
