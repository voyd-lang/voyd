// Run in a fresh process so that no cached compiler modules can mask
// accidental dependencies from the Wasm rebuild path.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (/^(?:@voyd-lang\/compiler|binaryen)(?:\/|$)/.test(specifier)) {
      throw new Error("Unexpected bootstrap dependency " + specifier);
    }
    const resolved = next(specifier, context);
    if (
      /(?:\/packages\/compiler\/(?:src|dist)|\/node_modules\/@voyd-lang\/compiler)\//.test(
        resolved.url,
      )
    ) {
      throw new Error("Unexpected compiler import " + resolved.url);
    }
    return resolved;
  },
});
