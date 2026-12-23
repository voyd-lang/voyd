import type { Context } from "@voyd-lang/js-host";
import { planFor, toHost } from "@voyd-lang/js-host/data.js";
import { typeOf } from "@voyd-lang/js-host/values.js";
import { renderVxToString } from "@voyd-lang/vx-dom/server";
import type { Content, OpenApi, Operation, Schema } from "./schema.js";

export type Reply = {
  status: number;
  body: string | Uint8Array;
  contentType: string;
  allow?: string;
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
  type,
  api,
  client,
}: {
  ctx: Context;
  type: string;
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
  const info = types[type];
  const isView =
    info?.kind === "union" &&
    info.variants?.every((id) => id.startsWith("Html::"));
  const resultTypes = isView ? [type] : (info?.variants ?? [type]);
  for (const id of resultTypes) {
    if (id === "void") continue;
    const result = planFor(types, id);
    if (isView) add("text/html", { type: "string" });
    else if (id === "String") add("text/plain", { type: "string" });
    else if (id === "Bytes")
      add("application/octet-stream", { type: "string", format: "binary" });
    else if (id === "pkg::web::Response") {
      add("text/plain", { type: "string" });
      add("text/html", { type: "string" });
    } else if (id.startsWith("pkg::web::Json<") && result.kind === "record") {
      const payload = result.fields.find((field) => field.name === "value");
      if (!payload) throw new Error("Missing JSON payload type");
      add("application/json", api.schema(payload.type));
    } else
      throw new Error(
        "Unsupported route response " + id + ". Wrap a data value with json().",
      );
  }
  if (type === "void") responses["204"] = { description: "No content" };
  else responses["200"] = { description: "Successful response", content };

  async function encode(value: unknown): Promise<Reply> {
    if (type === "void") return textReply("", 204);
    const id = resultTypes.length === 1 ? type : typeOf(value);
    if (!resultTypes.includes(id))
      throw new Error("Unexpected route response type " + id);
    const data = toHost(ctx, id, value);
    if (isView) return renderView(data, client);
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
    if (status < 200 || status > 599)
      throw new Error("Invalid HTTP response status " + status);
    return id === "pkg::web::Response"
      ? { status, body, contentType: content_type }
      : jsonReply(payload, status);
  }
  return { encode, responses };
}

export function jsonReply(data: unknown, status = 200): Reply {
  const body = JSON.stringify(data, (_key, value) => {
    if (typeof value === "bigint") return String(value);
    if (value instanceof Uint8Array)
      return Buffer.from(value).toString("base64");
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("Cannot encode non-finite number as JSON");
    }
    return value;
  });
  return { status, contentType: json, body };
}

async function renderView(tree: unknown, client: boolean): Promise<Reply> {
  const { html: markup, hydrationData } = await renderVxToString({ tree });
  const page = [
    '<!doctype html><html><head><meta charset="utf-8"></head><body>',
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
