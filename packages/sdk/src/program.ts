import {
  inspectArtifact,
  readArtifact,
  type RunOptions,
} from "@voyd-lang/js-host";
import type { CompileSuccessResult, VoydSdk } from "./shared.js";
import {
  createSandbox,
  direct,
  invocation,
  type RunIsolated,
} from "./sandbox.js";

/** Host services are independent of the compiler that produced the input. */
export function host(isolate: RunIsolated): Omit<VoydSdk, "compile"> {
  return {
    sandbox: (options = {}) => createSandbox(options, isolate),
    inspect: (program, selection) =>
      createSandbox({}, isolate).inspect(program, selection),
    async run<T>(
      request: RunOptions & { wasm: Uint8Array | WebAssembly.Module },
    ) {
      return direct(request, isolate, "wasm").run<T>(
        request.wasm,
        invocation(request),
      );
    },
  };
}

/** Share compiled instructions across invocations. Each host gets a fresh
 * instance, including each native test in the same compilation. */
export function program(
  module: WebAssembly.Module,
  isolate: RunIsolated,
): Pick<
  CompileSuccessResult,
  "module" | "inspect" | "run" | "runManaged" | "measure" | "runTests"
> {
  return {
    module,
    inspect: (options) => inspectArtifact(readArtifact(module), options),
    async run<T>(options: RunOptions) {
      return direct(options, isolate).run<T>(module, invocation(options));
    },
    runManaged: (options) =>
      direct(options, isolate).runManaged(module, invocation(options)),
    async measure(options) {
      return direct(options, isolate).measure(module, invocation(options));
    },
    async runTests(options = {}) {
      const { filter, reporter, signal, onDetachedFailure } = options;
      return direct(options, isolate, "test").runTests(module, {
        filter,
        reporter,
        signal,
        onDetachedFailure,
      });
    },
  };
}
