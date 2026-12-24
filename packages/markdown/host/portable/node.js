import { readFileSync } from "node:fs";
import { createPortableVoydPackageAdapter } from "@voyd-lang/package-adapter";
import * as bindings from "./renderer.wasm.mjs";

export default createPortableVoydPackageAdapter(
  readFileSync(new URL("./renderer.wasm", import.meta.url)),
  bindings,
);
