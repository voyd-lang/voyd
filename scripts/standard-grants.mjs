// Run with npm run generate:grants after editing std host contracts or CLI policy.
import { readFile, writeFile } from "node:fs/promises";
import { createSdk, generateBindings } from "@voyd-lang/sdk/browser";
import { compileGrantDeclarations, policyModel } from "./grants/policy.mjs";
import { limitBindings, policyBindings } from "./grants/typescript.mjs";
import { policyDeclarations, standardDeclaration } from "./native/policy.mjs";

const { program, definition } = await compileGrantDeclarations();
const model = policyModel(definition, program.capabilities);
const { operations, grants } = model;

// Browser-only capabilities stay outside the standard CLI and native grants.
const browser = await createSdk().compile({
  files: {
    "main.voyd": `pub use std::vx::Ui
pub use std::vx::browser::{ LocationRead, Navigation, ExternalNavigation, Document,
  StorageRead, StorageWrite, ClipboardRead, ClipboardWrite, Channels, ApiRead, ApiWrite }
pub use std::vx::canvas::{ CanvasDraw, CanvasMeasure }`,
  },
});
if (!browser.success) throw new Error(JSON.stringify(browser.diagnostics));

// HTTP services are installed per request, independently of CLI startup
// grants. Both hosts verify the declared wire signatures before dispatch.
const web = await createSdk().compile({
  source: `pub use pkg::web::{ CookieRead, CookieWrite, ResponseHeaders, Redirect }
pub use pkg::auth::{ AuthClient, AuthService, RequestIdentity }`,
});
if (!web.success) throw new Error(JSON.stringify(web.diagnostics));
const webOperations = web.capabilities.flatMap(({ operations }) =>
  operations.map(({ contract }) => contract),
);

const outputs = {
  "packages/sdk/src/web/grants.generated.ts": generateBindings(web, {
    grantsModule: "@voyd-lang/js-host",
  }),
  "packages/vx-dom/src/browser.generated.ts": generateBindings(browser, {
    grantsModule: "@voyd-lang/js-host",
  }),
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
    JSON.stringify({ operations, grants, services: webOperations }, null, 2) +
    "\n",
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
