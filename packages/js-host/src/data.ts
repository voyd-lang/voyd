import type { Context, Primitive, Primitives, Site } from "./contract.js";
import { record, typeOf, variant } from "./values.js";
import { decodeValue, encodeValue } from "./data/convert.js";
import { VoydDataError } from "./data/errors.js";
import { decodeMessage, encodeMessage } from "./data/messagepack.js";
import { planFor } from "./data/plan.js";
import { reify } from "./data/shape.js";

export { encodeJson } from "./data/json.js";
export {
  fromHost,
  toHost,
  prepareDecoder,
  prepareJsonDecoder,
} from "./data/convert.js";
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
  encode: encoder("msgpack"),
  decode: decoder("msgpack"),
  encode_data: encoder("data"),
  decode_data: decoder("data"),
  encode_json_data: encoder("json"),
  decode_json_data: decoder("json"),
};

function requested(ctx: Context, site: Site) {
  const type = site.types?.[0];
  if (!type)
    throw new TypeError(
      "Data primitive requires a type argument in Wasm metadata",
    );
  return planFor(ctx.artifact.types, type);
}

type Format = "data" | "json" | "msgpack";
function encoder(format: Format): Primitive {
  return (ctx, site, [value]) =>
    result(() => {
      const encoded = encodeValue(ctx, requested(ctx, site), {
        value,
        dynamic: format !== "msgpack",
        json: format === "json",
      });
      return format === "msgpack" ? encodeMessage(encoded) : encoded;
    });
}

function decoder(format: Format): Primitive {
  return (ctx, site, [value, options]) =>
    result(() => {
      const policy = typeOf(options?.unknown_fields);
      return decodeValue(ctx, requested(ctx, site), {
        value: format === "msgpack" ? decodeMessage(value) : value,
        ignoreUnknown: policy === "IgnoreUnknownFields",
        dynamic: format !== "msgpack",
        json: format === "json",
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
