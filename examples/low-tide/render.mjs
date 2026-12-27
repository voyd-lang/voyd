import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { renderNodeToString } from "@voyd-lang/vx-dom/server";

const wasm = await WebAssembly.compile(await readFile("app.wasm"));
const pages = await runWasm({ wasm, entryName: "pages", args: [] });
const template = await readFile("index.html", "utf8");
const documents = new Map();
for (const { file, title, body } of pages) {
  if (!/^[a-z0-9-]+\.html$/.test(file) || documents.has(file)) {
    throw new Error(`Invalid or duplicate output filename: ${file}`);
  }
  const text = renderNodeToString({ $variant: "Text", value: title });
  const html = template
    .replace("<!--title-->", () => text)
    .replace("<!--page-->", () => renderNodeToString(body));
  documents.set(file, html);
}

// Rebuild from scratch so removed or renamed stories don't stay online.
await rm("dist", { recursive: true, force: true });
await cp("public", "dist", { recursive: true });
const font = "node_modules/@fontsource-variable/newsreader";
await cp(
  `${font}/files/newsreader-latin-standard-normal.woff2`,
  "dist/newsreader.woff2",
);
await cp(`${font}/LICENSE`, "dist/newsreader-license.txt");
for (const [file, html] of documents) {
  await writeFile(`dist/${file}`, html);
  console.log(`dist/${file}`);
}
