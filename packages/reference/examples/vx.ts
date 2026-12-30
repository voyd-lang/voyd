import { mountVxProgram } from "@voyd-lang/vx-dom/browser";

export function start(container: Element, program: WebAssembly.Module) {
  // #region mount
  const app = mountVxProgram({
    container,
    program,
    services: ["time.sleep"],
  });
  // #endregion
  return app;
}

// #region server
import { renderVxPage } from "@voyd-lang/vx-dom/server";
import type { CompileSuccessResult } from "@voyd-lang/sdk";

export async function page(program: CompileSuccessResult<unknown>) {
  const value = { query: "ferry", results: ["First ferry"] };
  const tree = await program.run({ entryName: "page", args: [value] });
  const { html, seedData } = renderVxPage({
    tree,
    seed: { version: 1, value },
  });
  return `<main id="notes">${html}</main>
    <script id="initial" type="application/json">${seedData}</script>`;
}
// #endregion

// #region client
import { hydrateVxProgram } from "@voyd-lang/vx-dom/browser";

export function restore(document: Document, program: WebAssembly.Module) {
  return hydrateVxProgram({
    container: document.querySelector("#notes")!,
    program,
    services: ["time.sleep"],
    version: 1,
    seed: document.querySelector("#initial")!.textContent!,
    onHydrationMismatch: (change) => console.warn(change),
  });
}
// #endregion
