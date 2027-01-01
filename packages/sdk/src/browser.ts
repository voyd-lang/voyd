import { isolate } from "./worker/browser.js";
import {
  type CompileOptions,
  type CreateSdkOptions,
  type VoydSdk,
} from "./shared.js";
import { deferredCompiler } from "./deferred.js";
import { createSelfHostedCompiler } from "./selfhost/browser.js";
import type { SourceFile } from "./diagnostics.js";

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk => {
  const settings = { compilerCache: options.compilerCache };
  return deferredCompiler({
    options: settings,
    isolate,
    async load() {
      const { packagedInputs } = await import("./browser-inputs.js");
      return createSelfHostedCompiler({
        ...(await packagedInputs()),
        ...settings,
      });
    },
  });
};

export const compile = (
  source: string,
  options: Omit<CompileOptions, "source"> = {},
) => createSdk().compile({ ...options, source });

export const parse = (input: SourceFile) => createSdk().parse(input);
export type * from "./shared.js";
export { VoydPanic, restrictVoydPackageAdapter } from "./shared.js";

export * from "./grants.js";
export { generateBindings } from "./bindings.js";
export {
  memoryStorage,
  defineStorageProvider,
  storageRegistry,
  indexedDbStorage,
  webPersistentStorage,
  webTemporaryStorage,
  type StorageProvider,
  type StorageOptions,
} from "./storage/index.js";
export { browserInvalidations } from "./invalidations.js";
export { browserAuthenticator } from "./auth/authenticator.js";
