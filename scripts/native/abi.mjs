// The source of truth stays in @voyd-lang/lib. Generate checked-in, typed
// Rust bindings so consumers of the native crates need only Cargo.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../../packages/vx-dom/src/policy.ts";
import {
  ABI_SECTION,
  Kind,
  OutcomeStatus,
  TaskStatus,
} from "../../packages/lib/src/lib/abi.ts";
import { hostExports } from "../../packages/lib/src/lib/wasm-exports.ts";

const path = new URL("../../packages/lib/src/lib/abi.ts", import.meta.url);
const tree = ts.createSourceFile(
  path.pathname,
  readFileSync(path, "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const structs = [];
const snake = (s) =>
  s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()).replace(/^_/, "");

function rustType(node, parent) {
  if (
    ts.isTypeOperatorNode(node) &&
    node.operator === ts.SyntaxKind.ReadonlyKeyword
  )
    return rustType(node.type, parent);
  if (ts.isArrayTypeNode(node))
    return `Vec<${rustType(node.elementType, parent)}>`;
  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    if (name === "Record")
      return `HashMap<${node.typeArguments.map((t) => rustType(t, parent)).join(", ")}>`;
    if (!node.typeArguments) return name;
  }
  if (ts.isTypeLiteralNode(node)) {
    const fields = node.members.map((field) => {
      const key = field.name.text;
      const name = key === "type" ? "ty" : snake(key);
      const ty = rustType(
        field.type,
        parent + key[0].toUpperCase() + key.slice(1),
      );
      // A missing capability row is not a declaration of purity.
      const defaulted =
        field.questionToken &&
        !(parent === "Operation" && key === "effects") &&
        (ty === "bool" || ty.startsWith("Vec<"));
      const optional = field.questionToken && !defaulted;
      return `${key !== name ? '#[serde(rename="' + key + '")]' : ""} ${defaulted ? "#[serde(default)]" : ""}pub ${name}: ${optional ? "Option<" + ty + ">" : ty},`;
    });
    structs.push(
      `#[derive(Debug, Clone, Deserialize)] pub struct ${parent} { ${fields.join("\n")} }`,
    );
    return parent;
  }
  if (
    ts.isUnionTypeNode(node) &&
    node.types.every(
      (t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal),
    )
  )
    return "String";
  if (ts.isLiteralTypeNode(node) && ts.isNumericLiteral(node.literal))
    return "usize";
  const builtin = { string: "String", number: "usize", boolean: "bool" }[
    node.getText()
  ];
  if (!builtin) throw Error("No Rust representation for " + node.getText());
  return builtin;
}
for (const node of tree.statements.filter(ts.isTypeAliasDeclaration)) {
  const name = node.name.text;
  const ty = rustType(node.type, name);
  if (name === "Metrics") {
    const keys = node.type.members.map((m) => m.name.text);
    structs.push(`pub const METRICS:&[&str]=&${JSON.stringify(keys)};`);
  }
  if (ty !== name) structs.push(`pub type ${name}=${ty};`);
}
const enums = Object.entries({ Kind, OutcomeStatus, TaskStatus }).map(
  ([name, values]) => `pub mod ${snake(name)} {
${Object.entries(values)
  .map(([k, i]) => `pub const ${snake(k).toUpperCase()}:i32=${i};`)
  .join("\n")}
}`,
);
emit(
  "abi",
  `use serde::Deserialize;
use std::collections::HashMap;
pub const SECTION:&str=${JSON.stringify(ABI_SECTION)};
${structs.join("\n")}
${enums.join("\n")}`,
);
const abiType = (t) =>
  ({ eqref: "Local", externref: "HostRef", void: "()" })[t] ?? t;
const calls = Object.entries(hostExports).map(([symbol, signature]) => {
  const name =
    symbol === "$type"
      ? "type_id"
      : snake(symbol.slice(1).replaceAll(".", "_"));
  const args = signature.slice(0, -1).map(abiType);
  const params = args.length === 1 ? args[0] : "(" + args.join(", ") + ")";
  return `    ${name}: ${JSON.stringify(symbol)}, ${params} => ${abiType(signature.at(-1))};`;
});
emit(
  "wasmtime",
  `bindings! {
${calls.join("\n")}
}`,
);

// Both renderers enforce the same VX policy, including on headless hosts.
const patterns = (values) =>
  [...values].map((value) => JSON.stringify(value)).join(" | ");
const member = (name, values) =>
  `pub fn ${snake(name)}(s:&str)->bool {matches!(s, ${patterns(values)})}`;
const pair = (name, entries) =>
  `pub fn ${snake(name)}(tag:&str, field:&str)->bool {matches!((tag,field),${[...entries].map(([tag, values]) => `(${JSON.stringify(tag)}, ${patterns(values)})`).join(" | ")})}`;
emit(
  "web",
  [
    ...[
      "elements",
      "voidTags",
      "common",
      "formProperties",
      "formControls",
      "alignments",
      "loadingModes",
      "styleProperties",
    ].map((name) => member(name, policy[name])),
    member(
      "imageProtocol",
      policy.imageProtocols.map((s) => s.slice(0, -1)),
    ),
    member(
      "protocol",
      policy.linkProtocols.map((s) => s.slice(0, -1)),
    ),
    ...["bool", "i32"].map((type) =>
      member(
        type + "Attributes",
        [...policy.attributeTypes]
          .filter(([, t]) => t === type)
          .map(([name]) => name),
      ),
    ),
    pair("additional", policy.additional),
    pair("controlTypes", policy.controlTypes),
    pair("eventTags", Object.entries(policy.eventTags)),
  ].join("\n"),
);

function emit(crate, source) {
  const file = new URL(
    "../../native/crates/" + crate + "/src/generated.rs",
    import.meta.url,
  );
  const result = execFileSync("rustfmt", ["--edition", "2024"], {
    input: "// Generated by scripts/native/abi.mjs. Do not edit.\n" + source,
    encoding: "utf8",
  });
  if (!process.argv.includes("--check")) return writeFileSync(file, result);
  if (readFileSync(file, "utf8") !== result)
    throw Error("Run node scripts/native/abi.mjs to update " + file.pathname);
}
