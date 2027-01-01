import assert from "node:assert/strict";
import { build } from "esbuild";
import { createSdk } from "@voyd-lang/sdk";
import { launchChromium } from "./headless-chromium.mjs";

const app = await createSdk().compile({
  entryPath: "tests/integration/fixtures/storage.voyd",
});
if (!app.success) throw new Error(JSON.stringify(app.diagnostics));
const { outputFiles } = await build({
  stdin: {
    contents: `
      import {runWasm} from "@voyd-lang/js-host";
      import {indexedDbStorage,webPersistentStorage,webTemporaryStorage} from "@voyd-lang/sdk/storage";
      const options = {namespace:"journal",collections:["notes"]};
      export async function probe(wasm) {
        const db = indexedDbStorage(options);
        const run = (entryName, grants) => runWasm({wasm:Uint8Array.from(wasm), entryName,grants});
        try {
          return [
            await run("main",db.grants({collections:"readwrite"})),
            await run("preferences",db.grants({persistent:"readwrite", temporary:"readwrite"})),
            await run("preferences",[
              ...webPersistentStorage(options).grants({persistent:"readwrite"}),
              ...webTemporaryStorage(options).grants({temporary:"readwrite"}),
            ]),
          ];
        } finally { await db.close(); }
      }`,
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "StorageTest",
  conditions: ["voyd-source"],
});

const browser = await launchChromium();
try {
  const page = await browser.newPage();
  await page.route("http://localhost/**", (r) =>
    r.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("http://localhost/");
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(
    (bytes) => StorageTest.probe(bytes),
    Array.from(app.wasm),
  );
  assert.deepEqual(
    result,
    ["winner", "day/night", "day/night"].map((value) => ({
      $variant: "Ok",
      value,
    })),
  );
  console.log("Chromium IndexedDB and Web Storage passed");
} finally {
  await browser.close();
}
