import { isolate } from "./worker/node.js";
import {
  createCore,
  type Analysis,
  type CreateSdkOptions,
  type VoydSdk as Core,
} from "./shared.js";
import { serveWebModule, webHost } from "./node-host.js";
import { loadNodeSources } from "./node-sources.js";
import type { ServeWebAppOptions, ServeWebAppResult } from "./web.js";

export type VoydSdk<A = Analysis> = Core<A> & {
  serveWebModule: typeof serveWebModule;
  serveWebApp(options: ServeWebAppOptions): Promise<ServeWebAppResult<A>>;
};

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk => {
  const core = createCore(loadNodeSources, options, isolate);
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
} from "./web.js";
export { formatVoydStack } from "./debug.js";
export { runTests as runTestCases } from "./tests.js";
export type * from "./shared.js";
export { VoydPanic, restrictVoydPackageAdapter } from "./shared.js";

export * from "./grants.js";
export { generateBindings } from "./bindings.js";
