import { isolate } from "./worker/node.js";
import { deferredCompiler } from "./deferred.js";
import {
  type Analysis,
  type CreateSdkOptions,
  type VoydSdk as Core,
} from "./shared.js";
import { serveWebModule, webHost } from "./node-host.js";
import { createSelfHostedCompiler } from "./selfhost.js";
import { packagedInputs } from "./packaged.js";
import type { ServeWebAppOptions, ServeWebAppResult } from "./web.js";

export type VoydSdk<A = Analysis> = Core<A> & {
  serveWebModule: typeof serveWebModule;
  serveWebApp(options: ServeWebAppOptions): Promise<ServeWebAppResult<A>>;
};

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk => {
  const settings = { compilerCache: options.compilerCache };
  const core = deferredCompiler({
    options: settings,
    isolate,
    load: async () =>
      createSelfHostedCompiler({ ...(await packagedInputs()), ...settings }),
  });
  return { ...core, ...webHost(core.compile) };
};

export { serveWebModule };

export const serveWebApp = (
  options: ServeWebAppOptions,
): Promise<ServeWebAppResult> => createSdk().serveWebApp(options);

export {
  detectSrcRootForPath,
  createPackageResolver,
} from "@voyd-lang/lib/resolve-package.js";
export {
  collectNodeModulesDirs,
  describeVoydPackageAdapters,
  findVoydPackageAdapterSpecifiers,
  findVoydNativePackageProviders,
  findStorageAdapter,
  findVoydBrowserPackageProviders,
  type VoydNativePackageProvider,
  loadVoydPackageAdapters,
} from "./package-adapters.js";
export type {
  ServeWebAppOptions,
  ServeWebAppResult,
  ServeWebAppSuccessResult,
  ServeWebModuleOptions,
  WebServer,
  RequestInfo,
  WebPolicy,
} from "./web.js";
export { formatVoydStack } from "./debug.js";
export { runTests as runTestCases } from "./tests.js";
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
export { openAuthService, type ManagedAuthService } from "./auth/process.js";
export type {
  AuthService as AuthProvider,
  AuthRequest,
  AuthResponse,
} from "./auth/service.js";
