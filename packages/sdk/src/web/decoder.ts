import type { IncomingMessage } from "node:http";
import type { Context, ScalarSlot } from "@voyd-lang/js-host";
import { hasCustomConversion } from "@voyd-lang/lib/data-plan.js";
import {
  planFor,
  prepareJsonDecoder,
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
  /** Validated JSON retained only on a prepared decoder miss. The stream
   * must never be read a second time for the ordinary diagnostic path. */
  parsedBody?: unknown;
  params: Map<string, string>;
  query: URLSearchParams;
  maxBodyBytes: number;
};
type InputReader = (input: RequestInput) => unknown;
type Decoder = {
  plan?: RecordPlan;
  parameters: Parameter[];
  requestBody?: RequestBody;
  readSync?: (input: RequestInput) => unknown[];
  decode: (execution: Context, input: RequestInput) => Promise<unknown[]>;
};

/** Type resolution, field matching and scalar reader selection happen once. */
export function prepareRequest({
  ctx,
  type,
  pathNames,
  api,
  method,
  stats,
}: {
  ctx: Context;
  type?: string;
  pathNames: Set<string>;
  api: OpenApi;
  method: string;
  stats: { decoderPreparations: number };
}): Decoder {
  if (!type) {
    checkPath(pathNames, []);
    return { parameters: [], readSync: () => [], decode: async () => [] };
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

  const decoder = prepareJsonDecoder(ctx, type);
  stats.decoderPreparations++;
  return {
    plan: root,
    parameters,
    requestBody,
    readSync: requestBody || hasCustomConversion(root) ? undefined : readSync,
    async decode(execution, input) {
      const record: Record<string, unknown> = Object.create(null);
      for (const { field, read } of readers) {
        const value = await read(input);
        if (value !== undefined) record[field.name] = value;
      }
      return convert(record, execution);
    },
  };

  function readSync(input: RequestInput) {
    const record: Record<string, unknown> = Object.create(null);
    for (const { field, read } of readers) {
      const value = read(input);
      if (value !== undefined) record[field.name] = value;
    }
    return convert(record, ctx);
  }

  function convert(record: Record<string, unknown>, execution: Context) {
    try {
      return [decoder(record, execution)];
    } catch (error) {
      if (!(error instanceof VoydDataError)) throw error;
      throw new Rejection(400, error.category + " at " + error.path);
    }
  }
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
    case "bool": {
      const read = numberReader(plan.scalar);
      return (text) => Boolean(read(text) ?? invalid());
    }
    case "i32":
    case "f32":
    case "f64": {
      const read = numberReader(plan.scalar);
      return (text) => read(text) ?? invalid();
    }
    case "i64":
      return (text) => (/^-?\d{1,19}$/.test(text) ? BigInt(text) : invalid());
    case "Bytes":
      return (text) => {
        const bytes = Buffer.from(text, "base64");
        return bytes.toString("base64") === text ? bytes : invalid();
      };
  }
}

/** Shared URL grammar. The DTO or scalar binder checks i32 range separately. */
export function numberReader(
  type: ScalarSlot["type"],
): (text: string) => number | undefined {
  if (type === "bool")
    return (text) => (text === "true" ? 1 : text === "false" ? 0 : undefined);
  if (type === "i32")
    return (text) => (/^-?\d+$/.test(text) ? Number(text) : undefined);
  return (text) => {
    if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return;
    const n = type === "f32" ? Math.fround(Number(text)) : Number(text);
    return Number.isFinite(n) ? n : undefined;
  };
}

async function readBody(field: Field, input: RequestInput) {
  if (input.parsedBody !== undefined) return input.parsedBody;
  const parsed = await readJson(input, field.optional);
  if (!parsed) return;
  checkKeys(parsed.text);
  return parsed.value;
}

export async function readJson(
  { request, maxBodyBytes }: RequestInput,
  optional = false,
) {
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
  if (!size && optional) return;
  const media = request.headers["content-type"]
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (media !== "application/json" && !media?.endsWith("+json")) {
    throw new Rejection(415, "Expected a JSON request body");
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    return { text, value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof Rejection) throw error;
    throw new Rejection(400, "Invalid JSON at $.body");
  }
}

export function checkKeys(text: string) {
  // JSON.parse silently replaces repeated keys. Scan only valid JSON, honoring
  // quoted strings and escapes so "id" and "\u0069d" collide in the same object.
  const objects: Set<string>[] = [];
  for (const [token] of text.matchAll(/[{}]|"(?:\\.|[^"\\])*"(?:\s*:)?/g)) {
    if (token === "{") {
      if (objects.length >= 128)
        throw new Rejection(400, "JSON nesting limit exceeded at $.body");
      objects.push(new Set());
    } else if (token === "}") {
      objects.pop();
    } else if (token.endsWith(":")) {
      const fields = objects.at(-1)!;
      const key: string = JSON.parse(token.slice(0, -1));
      if (fields.has(key))
        throw new Rejection(400, "Duplicate field in $.body");
      fields.add(key);
    }
  }
}
