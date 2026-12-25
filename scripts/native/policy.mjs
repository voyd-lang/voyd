// Strict serde bindings for the same reflected records and unions used by
// the TypeScript readers. The Rust build needs neither Node nor Voyd.
const header =
  "// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.";

export function policyDeclarations({ types, selection, rules }) {
  return `${header}
use super::{optional_object, present};
use serde::Deserialize;

${[...types.values()].map(declaration).join("\n\n")}

impl Selection {
    pub(super) fn shorthand(name: &str) -> Option<Self> {
        let (kind, id) = name.split_once(':')?;
        match kind {
${selection.variants.map(selector).join("\n")}
            _ => None,
        }
    }
}

impl ExecutionLimits {
    pub(super) fn rules(&self) -> [super::LimitRule; ${rules.length}] {
        [
${rules.map(limitRule).join("\n")}
        ]
    }
}
`;
}

export function standardDeclaration(standard) {
  return `${header}
use serde::Deserialize;

${record(standard, "pub ")}
`;
}

function declaration(type) {
  if (type.kind === "record") return record(type, "pub(super) ");
  const tag = type.untagged
    ? "untagged"
    : `
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
`;
  const variants = type.variants.map(({ name, fields }) =>
    type.untagged
      ? `    ${name}(${typeName(fields[0].type)}),`
      : `    ${name} {\n${members(fields, { indent: "        " })}\n    },`,
  );
  return `#[derive(Deserialize)]
#[serde(${tag})]
pub(super) enum ${type.name} {
${variants.join("\n")}
}`;
}

function record({ name, fields }, visibility) {
  const derive = fields.every((field) => field.optional)
    ? "Default, Deserialize"
    : "Deserialize";
  const snapshot = name === "ExecutionLimits";
  return `#[derive(${derive})]
${snapshot ? "#[cfg_attr(test, derive(serde::Serialize))]\n" : ""}#[serde(deny_unknown_fields, rename_all = "camelCase")]
${visibility}struct ${name} {
${members(fields, { visibility, snapshot })}
}`;
}

function members(
  fields,
  { indent = "    ", visibility = "", snapshot = false },
) {
  return fields
    .flatMap(({ name, type, optional }) => {
      const lines = [];
      const nested = type.kind === "record";
      const rust = typeName(type);
      if (optional) {
        if (snapshot)
          lines.push('#[serde(skip_serializing_if = "Option::is_none")]');
        const reader = nested ? "optional_object" : "present";
        lines.push(`#[serde(default, deserialize_with = "${reader}")]`);
      } else if (nested) {
        lines.push('#[serde(deserialize_with = "super::object")]');
      }
      lines.push(
        `${visibility}${name}: ${optional ? "Option<" + rust + ">" : rust},`,
      );
      return lines.map((line) => indent + line);
    })
    .join("\n");
}

function typeName(type) {
  switch (type.kind) {
    case "array":
      return `Vec<${typeName(type.element)}>`;
    case "string":
      return "String";
    case "i64":
      return "usize";
    case "bool":
      return "bool";
    default:
      return type.name;
  }
}

function selector({ name, tag, fields }) {
  const initializers = fields.map(
    ({ name, optional }) =>
      `                ${name}: ${optional ? "None" : "id.into()"},`,
  );
  return `            "${tag}" => Some(Self::${name} {
${initializers.join("\n")}
            }),`;
}

function limitRule({ name, key, min, max, http }) {
  return `            super::LimitRule {
                name: "${key}",
                value: self.${name},
                bounds: ${min}..=${max},
                http: ${http},
            },`;
}
