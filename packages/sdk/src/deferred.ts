import { host } from "./program.js";
import type { RunIsolated } from "./sandbox.js";
import { useParseCache } from "./sources.js";
import type { CreateSdkOptions, VoydSdk } from "./shared.js";

/** The host is immediately available. Only a compiler method starts
 * loading the guest. Share its initialization across concurrent calls. */
export function deferredCompiler({
  options,
  isolate,
  load,
}: {
  options: CreateSdkOptions;
  isolate: RunIsolated;
  load: () => Promise<VoydSdk>;
}): VoydSdk {
  useParseCache(options);
  let pending: Promise<VoydSdk> | undefined;
  const compiler = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
  return {
    ...host(isolate),
    async compile(request) {
      return (await compiler()).compile(request);
    },
    async check(request) {
      return (await compiler()).check(request);
    },
    async parse(input) {
      return (await compiler()).parse(input);
    },
    async analyze(request) {
      return (await compiler()).analyze(request);
    },
    async document(request) {
      return (await compiler()).document(request);
    },
    async parseCacheStats() {
      return (await pending)?.parseCacheStats();
    },
    async semanticCacheStats() {
      return (await pending)?.semanticCacheStats();
    },
  };
}
