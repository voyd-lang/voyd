import type { Context } from "@voyd-lang/js-host";
import {
  encodeJson,
  planFor,
  toHost,
  type Plan,
} from "@voyd-lang/js-host/data.js";
import { typeOf } from "@voyd-lang/js-host/values.js";
import { hasCustomConversion } from "@voyd-lang/lib/data-plan.js";
import { renderVxToString } from "@voyd-lang/vx-dom/server";
import type { Content, OpenApi, Operation, Schema } from "./schema.js";

export type Reply = {
  status: number;
  body: string | Uint8Array;
  contentType: string;
  allow?: string;
  headers?: [string, string][];
};

export const clientPath = "/__voyd/client.js";
const plain = "text/plain; charset=utf-8";
const html = "text/html; charset=utf-8";
const json = "application/json; charset=utf-8";

export const textReply = (body: string, status = 200): Reply => ({
  body,
  status,
  contentType: plain,
});

/** Determine the permitted response types at registration. Json<T> retains T. */
export function prepareResponse({
  ctx,
  shape,
  api,
  client,
}: {
  ctx: Context;
  shape: string;
  api: OpenApi;
  client: boolean;
}) {
  const types = ctx.artifact.types;
  const responses: Operation["responses"] = {};
  const content: Content = {};
  const add = (media: string, schema: Schema) => {
    const old = content[media]?.schema;
    content[media] = { schema: old ? { anyOf: [old, schema] } : schema };
  };
  const canonical = (key: string) => types[key]?.canonical ?? key;
  const type = canonical(shape);
  const info = types[shape];
  // Unions flatten, so a route returning portable::Html<Msg> | Response presents
  // the three nominal HTML variants alongside Response. Project the actual
  // variant's data, then restore the VX discriminator at the view boundary.
  const alternatives = info?.variants ?? [shape];
  const views = new Map<string, string>();
  const shapes = new Map(alternatives.map((key) => [canonical(key), key]));
  let explicitStatus = false;
  let jsonPayload: Plan | undefined;
  let readsUserData = false;
  for (const [id, key] of shapes) {
    if (id === "void") continue;
    const result = planFor(types, key);
    readsUserData ||= hasCustomConversion(result);
    if (id.startsWith("pkg::vx::tree::Html::") && result.kind === "record") {
      views.set(id, types[id].name);
      content["text/html"] ??= { schema: { type: "string" } };
    } else if (id === "String") add("text/plain", { type: "string" });
    else if (id === "Bytes")
      add("application/octet-stream", { type: "string", format: "binary" });
    else if (id === "pkg::web::Response") {
      explicitStatus = true;
      add("text/plain", { type: "string" });
      content["text/html"] ??= { schema: { type: "string" } };
    } else if (id.startsWith("pkg::web::Json<") && result.kind === "record") {
      explicitStatus = true;
      const payload = result.fields.find((field) => field.name === "value");
      if (!payload) throw new Error("Missing JSON payload type");
      if (!info?.variants && !payload.optional) jsonPayload = payload.type;
      add("application/json", api.schema(payload.type));
    } else
      throw new Error(
        "Unsupported route response " + id + ". Wrap a data value with json().",
      );
  }
  if (type === "void") responses["204"] = { description: "No content" };
  else responses["200"] = { description: "Successful response", content };
  if (explicitStatus) {
    responses.default = { description: "Status set by the handler", content };
  }

  function convert(execution: Context, value: unknown) {
    if (type === "void") return { id: type, data: undefined };
    const id = info?.kind === "union" ? typeOf(value) : type;
    const key = shapes.get(id);
    if (!key) throw new Error("Unexpected route response type " + id);
    return { id, data: toHost(execution, key, value) };
  }

  async function encode(execution: Context, value: unknown): Promise<Reply> {
    const { id, data } = convert(execution, value);
    const view = views.get(id);
    if (view)
      return renderView({ ...(data as object), $variant: view }, client);
    return reply(id, data);
  }

  function encodeSync(value: unknown) {
    const { id, data } = convert(ctx, value);
    return reply(id, data);
  }

  function reply(id: string, data: unknown): Reply {
    if (id === "void") return textReply("", 204);
    if (id === "String") return textReply(data as string);
    if (id === "Bytes")
      return {
        status: 200,
        body: data as Uint8Array,
        contentType: "application/octet-stream",
      };
    const {
      status,
      body,
      content_type,
      value: payload,
    } = data as {
      status: number;
      body: string;
      content_type: string;
      value: unknown;
    };
    if (id !== "pkg::web::Response") return jsonReply(payload, status);
    if (
      !content_type ||
      content_type.length > 4096 ||
      /[^ -~]/.test(content_type)
    )
      throw new Error("Invalid HTTP response content type");
    return { status: checkedStatus(status), body, contentType: content_type };
  }
  return {
    encode,
    responses,
    jsonPayload,
    encodeSync: views.size || readsUserData ? undefined : encodeSync,
  };
}

export function jsonReply(
  data: unknown,
  status = 200,
  encode = encodeJson,
): Reply {
  return {
    status: checkedStatus(status),
    contentType: json,
    body: encode(data),
  };
}

function checkedStatus(status: number) {
  if (status < 200 || status > 599)
    throw new Error("Invalid HTTP response status " + status);
  return status;
}

async function renderView(tree: unknown, client: boolean): Promise<Reply> {
  const { html: markup, hydrationData } = await renderVxToString({ tree });
  const page = [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "</head><body>",
    '<div id="voyd-app">',
    markup,
    "</div>",
    '<script type="application/json" data-voyd-hydration="#voyd-app">',
    hydrationData.replaceAll("<", "\\u003c"),
    "</script>",
    client ? '<script type="module" src="' + clientPath + '"></script>' : "",
    "</body></html>",
  ].join("");
  return { status: 200, contentType: html, body: page };
}
