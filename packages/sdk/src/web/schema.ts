import type { Plan, RecordPlan, Scalar } from "@voyd-lang/js-host/data.js";

/** OpenAPI 3.1 and the request reader use the same resolved DTO graph. */
export type OpenApiDocument = {
  openapi: "3.1.0";
  info: { title: string; version: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

export type Operation = {
  parameters: Parameter[];
  requestBody?: RequestBody;
  responses: Record<string, { description: string; content?: Content }>;
  "x-voyd-effects": string[];
};
export type Parameter = {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  description?: string;
  schema: Schema;
};
export type RequestBody = {
  required: boolean;
  description?: string;
  content: Content;
};
export type Content = Record<string, { schema: Schema }>;
export type Schema = Record<string, unknown>;

export class OpenApi {
  readonly document: OpenApiDocument = {
    openapi: "3.1.0",
    info: { title: "Voyd application", version: "1.0.0" },
    paths: Object.create(null),
    components: { schemas: Object.create(null) },
  };
  readonly #components = new WeakMap<Plan, string>();

  /** Intern a component before descending so recursive edges can refer to it. */
  schema(plan: Plan): Schema {
    if (plan.kind === "primitive") return primitiveSchema(plan.scalar);
    if (plan.kind === "custom" && plan.representation.kind === "primitive")
      return this.schema(plan.representation);
    if (plan.kind === "array")
      return { type: "array", items: this.schema(plan.element) };
    if (plan.kind === "tuple") {
      return {
        type: "array",
        prefixItems: plan.items.map((item) => this.schema(item)),
        minItems: plan.items.length,
        maxItems: plan.items.length,
      };
    }
    if (plan.kind === "record" && !plan.nominal) return this.#record(plan);

    const key = this.#components.get(plan);
    if (key) return ref(key);
    const name = this.#componentName(plan.name);
    this.#components.set(plan, name);
    const schemas = this.document.components.schemas;
    schemas[name] = {};
    // A custom representation can itself contain the represented type.
    const payload =
      plan.kind === "custom"
        ? this.schema(plan.representation)
        : plan.kind === "record"
          ? this.#record(plan)
          : {
              oneOf: plan.variants.map(({ tag, payload }) =>
                this.#record(payload, tag),
              ),
              discriminator: { propertyName: "$variant" },
            };
    schemas[name] = { ...payload, ...description(plan.doc) };
    return ref(name);
  }

  #record(plan: RecordPlan, tag?: string): Schema {
    const properties: Record<string, Schema> = Object.fromEntries(
      plan.fields.map((field) => [
        field.name,
        { ...this.schema(field.type), ...description(field.doc) },
      ]),
    );
    const required = plan.fields
      .filter((field) => !field.optional)
      .map((field) => field.name);
    if (tag !== undefined) {
      properties.$variant = { const: tag };
      required.unshift("$variant");
    }
    return {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    };
  }

  #componentName(source: string): string {
    const base = source.replace(/[^a-zA-Z0-9_.-]/g, "_") || "Data";
    let name = base;
    let index = 1;
    while (Object.hasOwn(this.document.components.schemas, name)) {
      name = base + "_" + ++index;
    }
    return name;
  }
}

export const description = (doc?: string) => (doc ? { description: doc } : {});

const ref = (name: string): Schema => ({
  $ref: "#/components/schemas/" + name,
});

const primitiveSchema = (scalar: Scalar): Schema => {
  switch (scalar) {
    case "String":
      return { type: "string" };
    case "bool":
      return { type: "boolean" };
    case "i32":
      return { type: "integer", format: "int32" };
    case "u32":
      return {
        type: "integer",
        format: "uint32",
        minimum: 0,
        maximum: 4294967295,
      };
    case "u64":
      return { type: "string", pattern: "^[0-9]+$", format: "uint64" };
    // Keep all signed 64 bits when JSON is consumed by JavaScript.
    case "i64":
      return { type: "string", pattern: "^-?[0-9]+$", format: "int64" };
    case "f32":
      return { type: "number", format: "float" };
    case "f64":
      return { type: "number", format: "double" };
    case "Bytes":
      return { type: "string", contentEncoding: "base64" };
    case "void":
      return { type: "null" };
  }
};
