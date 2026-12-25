// Run with npm run generate:grants after editing std host contracts or CLI policy.
import { readFile, writeFile } from "node:fs/promises";
import { generateBindings } from "@voyd-lang/sdk/browser";
import { compileGrantDeclarations, policyModel } from "./grants/policy.mjs";
import { limitBindings, policyBindings } from "./grants/typescript.mjs";
import { policyDeclarations, standardDeclaration } from "./native/policy.mjs";

const { program, definition } = await compileGrantDeclarations();
const model = policyModel(definition, program.capabilities);
const { operations, grants } = model;

const outputs = {
  "packages/js-host/src/grants/standard.generated.ts": generateBindings(
    program,
    { grantsModule: "./operations.js" },
  ),
  "packages/js-host/src/grants/limits.generated.ts": await limitBindings(
    model.limits,
    model.rules,
  ),
  "apps/cli/src/policy.generated.ts": await policyBindings(model),
  "native/crates/runtime/src/standard.generated.json":
    JSON.stringify({ operations, grants }, null, 2) + "\n",
  "native/crates/runtime/src/grants/standard.rs": standardDeclaration(
    model.standard,
  ),
  "native/crates/runner/src/policy/wire.rs": policyDeclarations(model),
};
for (const [path, contents] of Object.entries(outputs)) {
  const target = new URL("../" + path, import.meta.url);
  if (!process.argv.includes("--check")) await writeFile(target, contents);
  else if (contents !== (await readFile(target, "utf8")))
    throw new Error(
      "Stale grant declarations in " + path + ". Run npm run generate:grants.",
    );
}
