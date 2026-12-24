import { located } from "./errors.js";
import { external } from "./external.js";
import type { Invocation } from "./machine.js";
import { checkCancelled } from "./cancellation.js";

/** A synchronous adapter can be called from an ordinary Wasm function,
 * including a codec or hash witness. Its optional import receives the
 * current task's adapter grant only for the duration of a Wasm call. */
export class NativeAdapters {
  static link(module: WebAssembly.Module) {
    const imports = WebAssembly.Module.imports(module);
    if (!imports.length) return;
    const [item] = imports;
    if (
      imports.length !== 1 ||
      item.kind !== "function" ||
      item.module !== "voyd" ||
      item.name !== "external"
    )
      throw new WebAssembly.LinkError("Unexpected imports in a Voyd module");
    return new NativeAdapters();
  }

  readonly imports = {
    voyd: {
      external: (index: number, args: unknown) => this.invoke(index, args),
    },
  };

  #active?: Invocation;

  enter(ctx: Invocation, run: () => unknown) {
    const caller = this.#active;
    // Only synchronous DTO conversion may reenter this instance. The
    // module's sync entry preserves the surrounding continuation chain.
    if (caller && (ctx !== caller || !ctx.scope.sync))
      throw new TypeError("Cannot reenter a synchronous Voyd adapter");
    this.#active = ctx;
    try {
      return run();
    } finally {
      this.#active = caller;
    }
  }

  private invoke(index: number, args: unknown) {
    const caller = this.#active;
    const site = caller?.artifact.sites[index];
    if (
      !caller ||
      site?.op !== "external" ||
      !site.operation?.external ||
      site.operation.effects?.length !== 0
    )
      throw new WebAssembly.LinkError("Invalid synchronous adapter request");
    const ctx = caller.restricted();
    const { bridge } = ctx.machine;
    this.#active = ctx;
    try {
      checkCancelled(ctx.signal);
      const value = external(ctx, site, bridge.readArgs(args));
      checkCancelled(ctx.signal);
      return bridge.pack(value, site.type);
    } catch (error) {
      throw located(error, site.span);
    } finally {
      this.#active = caller;
    }
  }
}
