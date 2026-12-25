import { format } from "prettier";

const header =
  "// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.";

// Keep the SDK's type, documentation and numeric bounds in a small module
// that can also be loaded by an isolated worker without importing the CLI.
export function limitBindings(limits, rules) {
  const entries = rules.map(
    ({ key, min, max, http }) =>
      `${key}: Object.freeze({ min: ${min}, max: ${max}, http: ${http} }),`,
  );
  return typescript(`
    export type ${limits.name} = Readonly<${recordType(limits.fields)}>;

    export const executionLimitRules = Object.freeze({
      ${entries.join("\n")}
    } satisfies Record<keyof ${limits.name}, {min: number; max: number; http: boolean}>);
  `);
}

export function policyBindings({ types, standard, grants }) {
  const declarations = [...types.values()].filter(
    ({ name }) => name !== "ExecutionLimits",
  );
  return typescript(`
    import type { ExecutionLimits } from "@voyd-lang/sdk/grants";
    import { record, tagged, list, optional, id, readExecutionLimits } from "./policy-format.js";

    ${declarations.map(declaration).join("\n\n")}

    ${declarations.map(reader).join("\n\n")}

    ${declaration(standard)}

    export const standardGrants: readonly ${standard.name}[] = ${JSON.stringify(grants)};
  `);
}

function typescript(source) {
  return format(header + "\n" + source, { parser: "typescript" });
}

function declaration(type) {
  const body =
    type.kind === "record"
      ? recordType(type.fields)
      : type.variants
          .map(({ tag, fields }) =>
            type.untagged ? typeName(fields[0].type) : recordType(fields, tag),
          )
          .join(" | ");
  return `export type ${type.name} = ${body};`;
}

function recordType(fields, tag) {
  const kind = tag ? `kind: ${JSON.stringify(tag)};` : "";
  const members = fields.map(({ key, type, optional, documentation }) => {
    const doc = documentation
      ? `/** ${documentation.replaceAll("*/", "* /")} */\n`
      : "";
    return `${doc}${key}${optional ? "?" : ""}: ${typeName(type)};`;
  });
  return `{\n${kind}\n${members.join("\n")}\n}`;
}

function typeName(type) {
  switch (type.kind) {
    case "array":
      return typeName(type.element) + "[]";
    case "bool":
      return "boolean";
    case "i64":
      return "number";
    case "string":
      return "string";
    default:
      return type.name;
  }
}

function reader(type) {
  const { name } = type;
  if (type.kind === "record")
    return `export const read${name} = record<${name}>("${name}", ${fieldReaders(type.fields)});`;
  if (type.untagged) {
    const members = type.variants.map(({ fields }) => fields[0].type);
    const tagged = members.find((member) => member.kind === "union");
    if (
      members.length !== 2 ||
      !tagged ||
      !members.some((member) => member.kind === "string")
    )
      throw new Error("Expected a string or a tagged selection in " + name);
    return `function read${name}(value: unknown): ${name} {
      return typeof value === "string" ? value : read${tagged.name}(value);
    }`;
  }
  const variants = type.variants.map(
    ({ tag, fields }) => `${tag}: ${fieldReaders(fields)}`,
  );
  return `export const read${name} = tagged<${name}>({${variants.join(",")}});`;
}

function fieldReaders(fields) {
  const members = fields.map(({ key, type, optional }) => {
    const read = fieldReader(type);
    return `${key}: ${optional ? "optional(" + read + ")" : read}`;
  });
  return `{${members.join(",")}}`;
}

function fieldReader(type) {
  switch (type.kind) {
    case "array":
      return `list(${fieldReader(type.element)})`;
    case "string":
      return "id";
    case "record":
    case "union":
      return "read" + type.name;
    default:
      throw new Error("Unsupported policy field type " + type.kind);
  }
}
