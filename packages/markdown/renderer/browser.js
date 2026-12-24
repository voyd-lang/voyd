import { createPortableVoydPackageAdapter } from "@voyd-lang/package-adapter";
import * as bindings from "./renderer.wasm.mjs";

const response = await fetch(new URL("./renderer.wasm", import.meta.url));
if (!response.ok) throw new Error("Unable to load the Markdown renderer");

export default createPortableVoydPackageAdapter(
  new Uint8Array(await response.arrayBuffer()),
  bindings,
);
