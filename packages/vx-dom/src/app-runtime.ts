import type { VxAppRuntime } from "./types.js";

/** Any compiled SDK program or a worker proxy with the same call signature. */
export type VoydVxAppHost = {
  run(options: { entryName: string; args: unknown[] }): Promise<unknown>;
};

export type CreateVoydVxAppRuntimeOptions<Model> = {
  host: VoydVxAppHost;
  initialModel: Model;
  exports?: { view?: string; update?: string };
  withEvent?: boolean;
};

/** State lives outside Wasm. Each call crosses the typed SDK boundary and
 * receives a value snapshot. A failed update leaves the old model in place. */
export function createVoydVxAppRuntime<Model, Msg = unknown>(
  options: CreateVoydVxAppRuntimeOptions<Model>,
): VxAppRuntime<Model, Msg> {
  const view = options.exports?.view ?? "view";
  const update = options.exports?.update ?? "update";
  let model = options.initialModel;
  let disposed = false;
  return {
    render() {
      if (disposed) throw new Error("VX application disposed");
      return options.host.run({ entryName: view, args: [model] });
    },
    async dispatch(message, input) {
      if (disposed) throw new Error("VX application disposed");
      const args = options.withEvent
        ? [model, message, input]
        : [model, message];
      const next = await options.host.run({ entryName: update, args });
      if (!disposed) model = next as Model;
    },
    getSnapshot: () => model,
    dispose() {
      disposed = true;
    },
  };
}
