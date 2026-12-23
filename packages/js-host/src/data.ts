import type { Context, Primitive, Primitives, Site } from "./contract.js";
import { record, typeOf, variant } from "./values.js";
import { decodeValue, encodeValue } from "./data/convert.js";
import { VoydDataError } from "./data/errors.js";
import { decodeMessage, encodeMessage } from "./data/messagepack.js";
import { planFor } from "./data/plan.js";
import { reify } from "./data/shape.js";

export { fromHost, toHost, prepareDecoder } from "./data/convert.js";
export { VoydDataError } from "./data/errors.js";
export {
  dtoSchema,
  planFor,
  type Plan,
  type RecordPlan,
  type Field,
  type Scalar,
} from "./data/plan.js";

export const dataPrimitives: Primitives = {
  shape_of: (ctx, site) => reify(requested(ctx, site)),
  try_shape_of: (ctx, site) => {
    try {
      return variant("Some", { value: reify(requested(ctx, site)) });
    } catch (error) {
      if (
        error instanceof VoydDataError &&
        error.category === "InvalidShapeReference"
      ) {
        return variant("None");
      }
      throw error;
    }
  },
  encode: encoder(false),
  decode: decoder(false),
  encode_data: encoder(true),
  decode_data: decoder(true),
};

function requested(ctx: Context, site: Site) {
  const type = site.types?.[0];
  if (!type)
    throw new TypeError(
      "Data primitive requires a type argument in Wasm metadata",
    );
  return planFor(ctx.artifact.types, type);
}

function encoder(dynamic: boolean): Primitive {
  return (ctx, site, [value]) =>
    result(() => {
      const encoded = encodeValue(ctx, requested(ctx, site), {
        value,
        dynamic,
      });
      return dynamic ? encoded : encodeMessage(encoded);
    });
}

function decoder(dynamic: boolean): Primitive {
  return (ctx, site, [value, options]) =>
    result(() => {
      const policy = typeOf(options?.unknown_fields);
      return decodeValue(ctx, requested(ctx, site), {
        value: dynamic ? value : decodeMessage(value),
        ignoreUnknown: policy === "IgnoreUnknownFields",
        dynamic,
      });
    });
}

function result(operation: () => unknown) {
  try {
    return variant("Ok", { value: operation() });
  } catch (error) {
    // Only data failures are recoverable. In particular, a panic or other
    // exception thrown by a Wasm CustomDto method must keep unwinding.
    if (!(error instanceof VoydDataError)) throw error;
    const { category, path, expected, actual, message, custom } = error;
    const kind = custom
      ? variant(category, { cause: record("CustomDtoError", custom) })
      : variant(category);
    return variant("Err", {
      error: record("DecodeError", {
        kind,
        category,
        path,
        expected,
        actual,
        message,
      }),
    });
  }
}
