import type { IncomingMessage } from "node:http";
import type { Context } from "@voyd-lang/js-host";
import {
  planFor,
  prepareDecoder,
  VoydDataError,
  type Field,
  type Plan,
  type RecordPlan,
} from "@voyd-lang/js-host/data.js";
import {
  description,
  type OpenApi,
  type Parameter,
  type RequestBody,
} from "./schema.js";

export type RequestInput = {
  request: IncomingMessage;
  params: Map<string, string>;
  query: URLSearchParams;
  maxBodyBytes: number;
};
type InputReader = (input: RequestInput) => unknown;
type Decoder = {
  parameters: Parameter[];
  requestBody?: RequestBody;
  decode: (input: RequestInput) => Promise<unknown[]>;
};

/** Type resolution, field matching and scalar reader selection happen once. */
export function prepareRequest({
  ctx,
  type,
  pathNames,
  api,
  method,
}: {
  ctx: Context;
  type?: string;
  pathNames: Set<string>;
  api: OpenApi;
  method: string;
}): Decoder {
  if (!type) {
    checkPath(pathNames, []);
    return { parameters: [], decode: async () => [] };
  }
  const root = requireRecord(planFor(ctx.artifact.types, type), "request");
  const params = root.fields.find((field) => field.name === "params");
  checkPath(
    pathNames,
    params ? requireRecord(params.type, "params").fields : [],
  );
  const parameters: Parameter[] = [];
  let requestBody: RequestBody | undefined;
  const readers = root.fields.map((field) => {
    if (field.name !== "body") {
      return { field, read: prepareGroup(field, parameters, api) };
    }
    if (method === "GET")
      throw new Error("GET routes cannot require a request body");
    requestBody = {
      required: !field.optional,
      ...description(field.doc),
      content: { "application/json": { schema: api.schema(field.type) } },
    };
    return { field, read: (input: RequestInput) => readBody(field, input) };
  });

  const decoder = prepareDecoder(ctx, type);
  return {
    parameters,
    requestBody,
    async decode(input) {
      const record: Record<string, unknown> = Object.create(null);
      for (const { field, read } of readers) {
        const value = await read(input);
        if (value !== undefined) record[field.name] = value;
      }
      try {
        return [decoder(record)];
      } catch (error) {
        if (!(error instanceof VoydDataError)) throw error;
        throw new Rejection(400, error.category + " at " + error.path);
      }
    },
  };
}

export class Rejection extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function requireRecord(plan: Plan, name: string): RecordPlan {
  if (plan.kind === "record") return plan;
  throw new Error(
    "Expected a public record for " + name + ", got " + plan.name,
  );
}

function checkPath(names: Set<string>, fields: Field[]) {
  const mismatch =
    names.size !== fields.length ||
    fields.some((field) => !names.has(field.name) || field.optional);
  if (mismatch) {
    const expected = [...names].join(", ") || "(none)";
    const actual =
      fields
        .map((field) => field.name + (field.optional ? "?" : ""))
        .join(", ") || "(none)";
    throw new Error(
      "Route path parameters must match params. Path has " +
        expected +
        ", request has " +
        actual,
    );
  }
}

function prepareGroup(
  field: Field,
  parameters: Parameter[],
  api: OpenApi,
): InputReader {
  const group = field.name;
  const location =
    group === "params" ? "path" : group === "headers" ? "header" : "query";
  if (!["params", "headers", "query"].includes(group) || field.optional) {
    throw new Error(
      "Use required params, query and headers groups, or a JSON body. Unexpected request field " +
        group,
    );
  }
  const fields = requireRecord(field.type, group).fields;
  const keys = new Set(fields.map(({ name }) => name));
  const readers = fields.map((member) => {
    const key =
      location === "header"
        ? member.name.toLowerCase().replaceAll("_", "-")
        : member.name;
    const path = "$." + group + "." + member.name;
    const repeated = member.type.kind === "array";
    if (repeated && location !== "query")
      throw new Error("Only query fields can repeat: " + path);
    const parse = scalarReader(
      member.type.kind === "array" ? member.type.element : member.type,
      path,
    );
    parameters.push({
      name: key,
      in: location,
      required: !member.optional,
      ...description(member.doc),
      schema: api.schema(member.type),
    });
    return (input: RequestInput, output: Record<string, unknown>) => {
      const values = readValues(input, location, key);
      if (values.length === 0) {
        if (member.optional) return;
        throw new Rejection(400, "Missing " + path);
      }
      if (values.length > 1 && !repeated)
        throw new Rejection(400, "Duplicate " + path);
      output[member.name] = repeated ? values.map(parse) : parse(values[0]);
    };
  });

  return (input) => {
    if (group === "query") {
      for (const name of input.query.keys()) {
        if (!keys.has(name))
          throw new Rejection(400, "Unexpected query parameter " + name);
      }
    }
    const result: Record<string, unknown> = Object.create(null);
    readers.forEach((read) => read(input, result));
    return result;
  };
}

function readValues(
  input: RequestInput,
  location: Parameter["in"],
  key: string,
) {
  switch (location) {
    case "query":
      return input.query.getAll(key);
    case "header":
      return input.request.headersDistinct[key] ?? [];
    case "path":
      return input.params.has(key) ? [input.params.get(key)!] : [];
  }
}

type Parse = (text: string) => unknown;
function scalarReader(plan: Plan, path: string): Parse {
  if (plan.kind === "custom") return scalarReader(plan.representation, path);
  if (plan.kind !== "primitive" || plan.scalar === "void") {
    throw new Error(
      "Expected scalar request field at " + path + ", got " + plan.name,
    );
  }
  const invalid = (): never => {
    throw new Rejection(400, "Invalid " + plan.name + " at " + path);
  };
  switch (plan.scalar) {
    case "String":
      return (text) => text;
    case "bool":
      return (text) =>
        text === "true" ? true : text === "false" ? false : invalid();
    case "i32":
      return (text) => (/^-?\d+$/.test(text) ? Number(text) : invalid());
    case "i64":
      return (text) => (/^-?\d{1,19}$/.test(text) ? BigInt(text) : invalid());
    case "f32":
    case "f64":
      return (text) => {
        if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) invalid();
        const n =
          plan.scalar === "f32" ? Math.fround(Number(text)) : Number(text);
        return Number.isFinite(n) ? n : invalid();
      };
    case "Bytes":
      return (text) => {
        const bytes = Buffer.from(text, "base64");
        return bytes.toString("base64") === text ? bytes : invalid();
      };
  }
}

async function readBody(field: Field, { request, maxBodyBytes }: RequestInput) {
  const tooLarge = () =>
    new Rejection(413, "Request body exceeds the configured limit");
  if (Number(request.headers["content-length"]) > maxBodyBytes)
    throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw tooLarge();
    chunks.push(chunk);
  }
  if (!size && field.optional) return;
  const media = request.headers["content-type"]
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (media !== "application/json" && !media?.endsWith("+json")) {
    throw new Rejection(415, "Expected a JSON request body");
  }
  let data: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    data = JSON.parse(text);
  } catch {
    throw new Rejection(400, "Invalid JSON at $.body");
  }
  return wireInput(field.type, data);
}

/** Only adapt values that JSON cannot express. Validation belongs to the shared codec. */
function wireInput(plan: Plan, value: unknown, depth = 0): unknown {
  if (depth > 128) throw new Rejection(400, "JSON nesting limit exceeded");
  const next = (child: Plan, input: unknown) =>
    wireInput(child, input, depth + 1);
  switch (plan.kind) {
    case "primitive":
      if (
        (plan.scalar === "i64" || plan.scalar === "Bytes") &&
        typeof value === "string"
      ) {
        return scalarReader(plan, "$.body")(value);
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Rejection(400, "Non-finite number at $.body");
      }
      return value;
    case "custom":
      return next(plan.representation, value);
    case "array":
      return Array.isArray(value)
        ? value.map((item) => next(plan.element, item))
        : value;
    case "tuple":
      return Array.isArray(value)
        ? value.map((item, i) =>
            plan.items[i] ? next(plan.items[i], item) : item,
          )
        : value;
    case "record":
    case "union": {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return value;
      const input = value as Record<string, unknown>;
      if (plan.kind === "union") {
        const choice = plan.variants.find(
          (variant) => variant.tag === input.$variant,
        );
        return choice ? next(choice.payload, input) : input;
      }
      for (const child of plan.fields) {
        if (Object.hasOwn(input, child.name))
          input[child.name] = next(child.type, input[child.name]);
      }
      return input;
    }
  }
}
