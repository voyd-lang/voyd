import { beforeAll, expect, it } from "vitest";
import { compileGrantDeclarations, policyModel } from "../grants/policy.mjs";

// Compile the real module once. Exercise generator failures by changing
// copies of the reflected data without editing or recompiling the source.
let definition;
let capabilities;
beforeAll(async () => {
  const compiled = await compileGrantDeclarations();
  definition = compiled.definition;
  capabilities = compiled.program.capabilities;
  policyModel(definition, capabilities);
});

it("rejects missing limits and bounds that JS would round", () => {
  const policy = structuredClone(definition);
  policy.limits.max_tasks.max = 9007199254740993n;
  expect(() => policyModel(policy, capabilities)).toThrow(
    /Invalid execution limit rule for max_tasks/,
  );
  delete policy.limits.max_tasks;
  expect(() => policyModel(policy, capabilities)).toThrow(
    /rule for every execution limit/,
  );
});

it("rejects ambiguous aliases and groups that expose a restricted operation", () => {
  const policy = structuredClone(definition);
  const sleep = policy.grants.find(
    (grant) => grant.id === "voyd.std.time.sleep",
  );
  sleep.names.push("output");
  expect(() => policyModel(policy, capabilities)).toThrow(
    /Duplicate grant alias output/,
  );
  sleep.names.pop();
  sleep.request = false;
  expect(() => policyModel(policy, capabilities)).toThrow(
    /HTTP grant includes a restricted operation/,
  );
});

it("requires a policy decision when the public clock gains an operation", () => {
  const changed = structuredClone(capabilities);
  const clock = changed.find((capability) => capability.id === "voyd.std.time.clock");
  clock.operations.push({
    contract: { id: "voyd.std.time.extra", effect: clock.id },
  });
  expect(() => policyModel(definition, changed)).toThrow(
    /grant membership for voyd.std.time/,
  );
});
