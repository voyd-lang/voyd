import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  generateDocumentation,
  renderDocumentationSite,
} from "@voyd-lang/sdk/doc-generation";

// Resolve the public imports together so a VX or web signature links to
// the exact declarations of Result, Optional and other shared types.
// "std" is a reserved module name. Give its exports a temporary scope.
const { model, diagnostics } = await generateDocumentation({
  source: `pub mod library
  //! Everyday names come from the prelude. Import specialized modules explicitly.
  pub use std::all

pub use pkg::vx
pub use pkg::web
`,
  files: {},
  entryPath: "/src/pkg.voyd",
  namespace: "pkg",
  format: "json",
});
if (diagnostics.some((error) => error.severity === "error"))
  throw new Error(diagnostics.map((error) => error.message).join("\n"));

const publicPath = (id) => id.replace(/^pkg::library(?=::|$)/, "std");
const modules = model.modules.filter((mod) => mod.id !== model.entryModule);
for (const mod of modules) {
  mod.id = publicPath(mod.id);
  for (const item of mod.items)
    for (const member of [item, ...item.members])
      for (const ref of member.references ?? [])
        if (ref.target) ref.target = publicPath(ref.target);
}

const htmlFileName = "index.html";
const { content, pages } = renderDocumentationSite({
  model: { entryModule: "std", modules },
  htmlFileName,
});
const out = join(import.meta.dirname, "../public/api");
await mkdir(out, { recursive: true });
pages.set(htmlFileName, content);
for (const [name, html] of pages) await writeFile(join(out, name), html);
console.log("Generated API reference for", modules.length, "public modules.");
