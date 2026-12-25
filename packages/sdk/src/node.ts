import { isolate } from "./worker/node.js";
import {
  createCore,
  type CreateSdkOptions,
  type VoydSdk as Core,
} from "./shared.js";
import { loadNodeSources } from "./node-sources.js";
import type { ServeWebAppOptions, ServeWebAppResult } from "./web.js";

export type VoydSdk = Core & {
  serveWebModule: typeof serveWebModule;
  serveWebApp(options: ServeWebAppOptions): Promise<ServeWebAppResult>;
};

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk => {
  const core = createCore(loadNodeSources, options, isolate);
  return {
    ...core,
    serveWebModule,
    async serveWebApp(request) {
      const { serveWebApp } = await import("./web.js");
      return serveWebApp(request, core.compile);
    },
  };
};

export const serveWebModule = async (
  options: import("./web.js").ServeWebModuleOptions,
) => {
  const { serveWebModule } = await import("./web.js");
  return serveWebModule(options);
};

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
