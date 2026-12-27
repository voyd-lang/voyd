// Share the programs from the web and application integration suites.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureCompiler } from "../selfhost/fixture-compiler.mjs";

const dir = process.argv[2];
const sdk = await fixtureCompiler();
const fixture = (name) =>
  readFileSync("tests/integration/fixtures/web/" + name + ".voyd", "utf8");
const routes = fixture("routes");
const programs = {
  routes: { source: routes },
  views: { source: fixture("views") },
  payload: { source: fixture("payload") },
  mismatch: { source: routes.replace("/users/:id", "/users/:name") },
  reading: { entryPath: "examples/reading-room/src/main.voyd" },
};
for (const [name, source] of Object.entries(programs)) {
  for (const mode of ["debug", "optimized"]) {
    const result = await sdk.compile({
      ...source,
      optimize: mode === "optimized",
    });
    if (!result.success) throw Error(JSON.stringify(result.diagnostics));
    writeFileSync(join(dir, name + "." + mode + ".wasm"), result.wasm);
  }
}
