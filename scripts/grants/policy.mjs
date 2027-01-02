import { deepStrictEqual, ok } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSdk } from "@voyd-lang/sdk/browser";
import { declarations } from "./shapes.mjs";

export async function compileGrantDeclarations() {
  const policy = new URL("../../apps/cli/policy.voyd", import.meta.url);
  const program = await createSdk().compile({
    files: {
      "main.voyd": `pub use std::input::Input
pub use std::io::{ ReadStdin, WriteStdout }
pub use std::output::{ Output, Stderr }
pub use std::process::Exit
pub use std::time::{ Clock, Sleep }
pub use std::log::Log
pub use std::env::Env
pub use std::storage::raw::{ PersistentRead, PersistentWrite, TemporaryRead, TemporaryWrite, CollectionRead, VersionedScan, CollectionWrite }
pub use std::fs::{ Read, Write, ReadAt, Append }
pub use src::policy::policy_definition`,
      "policy.voyd": await readFile(policy, "utf8"),
    },
  });
  if (!program.success) throw new Error(JSON.stringify(program.diagnostics));

  // Only this checked-in entry runs, without grants, at generation time.
  const definition = await program.run({ entryName: "policy_definition" });
  const platform = await createSdk().compile({
    source: await readFile(
      new URL("../../packages/auth/src/platform.voyd", import.meta.url),
      "utf8",
    ),
  });
  if (!platform.success) throw new Error(JSON.stringify(platform.diagnostics));
  return {
    program,
    platform,
    definition,
    capabilities: [...program.capabilities, ...platform.capabilities],
  };
}

export function policyModel(definition, capabilities) {
  const types = declarations(definition.policy, { untagged: ["Grant"] });
  const limits = types.get("ExecutionLimits");
  ok(limits?.kind === "record", "Expected an ExecutionLimits record");
  const selection = types.get("Selection");
  ok(selection?.kind === "union", "Expected a Selection union");
  for (const { tag, fields } of selection.variants) {
    // A shorthand is just the variant tag and its one required ID.
    const required = fields.filter((field) => !field.optional);
    ok(
      required.length === 1 &&
        required[0].key === tag &&
        required[0].type.kind === "string",
      "Expected a single required ID for selector " + tag,
    );
  }
  const standard = declarations(definition.standard_grant).get("StandardGrant");
  ok(standard?.kind === "record", "Expected a StandardGrant record");
  const { grants } = definition;
  return {
    types,
    selection,
    standard,
    grants,
    limits,
    rules: limitRules(limits, definition.limits),
    operations: operationsFor(grants, capabilities),
  };
}

// Converting i64s to JS numbers is safe only inside the portable range.
// Do this at generation time so both parsers enforce exactly the same bounds.
function limitRules(limits, rules) {
  deepStrictEqual(
    Object.keys(rules).sort(),
    limits.fields.map(({ name }) => name).sort(),
    "Declare a rule for every execution limit",
  );
  return limits.fields.map(({ name, key, type, optional }) => {
    const { min, max, http } = rules[name];
    ok(optional && type.kind === "i64", "Expected optional i64 for " + name);
    ok(
      typeof min === "bigint" &&
        typeof max === "bigint" &&
        0n <= min &&
        min <= max &&
        max <= BigInt(Number.MAX_SAFE_INTEGER) &&
        typeof http === "boolean",
      "Invalid execution limit rule for " + name,
    );
    return { name, key, min: Number(min), max: Number(max), http };
  });
}

// Compare against the actual public operation contracts. A capability
// gaining a member must never silently broaden a grant or HTTP access.
function operationsFor(grants, capabilities) {
  const selected = new Map(grants.map((grant) => [grant.id, grant]));
  const grouped = new Set(grants.flatMap((grant) => grant.capabilities));
  const operations = capabilities
    .filter(
      ({ id, operations }) =>
        grouped.has(id) ||
        operations.some(({ contract }) => selected.has(contract.id)),
    )
    .flatMap(({ operations }) => operations.map(({ contract }) => contract));
  const aliases = new Set();
  for (const grant of grants) {
    ok(
      grant.names.includes(grant.id),
      "Missing canonical grant name " + grant.id,
    );
    for (const name of grant.names) {
      ok(
        name && !name.includes(":") && !/[\s\p{C}]/u.test(name),
        "Invalid grant alias " + name,
      );
      ok(!aliases.has(name), "Duplicate grant alias " + name);
      aliases.add(name);
    }
    for (const id of grant.capabilities)
      ok(
        capabilities.some((cap) => cap.id === id),
        "Unknown capability " + id,
      );
    const members = operations
      .filter(
        (op) => op.id === grant.id || grant.capabilities.includes(op.effect),
      )
      .map((op) => op.id);
    ok(members.length, "Unknown host grant " + grant.id);
    deepStrictEqual(
      members.toSorted(),
      grant.operations.toSorted(),
      "Check CLI grant membership for " + grant.id,
    );
    for (const id of members) {
      ok(
        !grant.request || selected.get(id)?.request,
        "HTTP grant includes a restricted operation " + id,
      );
    }
  }
  for (const op of operations)
    ok(selected.has(op.id), "Missing CLI grant for " + op.id);
  return operations;
}
