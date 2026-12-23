import {
  createCore,
  type CreateSdkOptions,
  type VoydSdk as Core,
} from "./shared.js";
import { loadNodeSources } from "./node-sources.js";
import type { ServeWebAppOptions, ServeWebAppResult } from "./web.js";

export type VoydSdk = Core & {
  serveWebApp(options: ServeWebAppOptions): Promise<ServeWebAppResult>;
};

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk => {
  const core = createCore(loadNodeSources, options);
  return {
    ...core,
    async serveWebApp(request) {
      const { serveWebApp } = await import("./web.js");
      return serveWebApp(request, core.compile);
    },
  };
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
  findVoydPackageAdapterSpecifiers,
  loadVoydPackageAdapters,
} from "./package-adapters.js";
export type {
  ServeWebAppOptions,
  ServeWebAppResult,
  ServeWebAppSuccessResult,
} from "./web.js";
export { formatVoydStack } from "./debug.js";
export type * from "./shared.js";
export { VoydPanic, restrictVoydPackageAdapter } from "./shared.js";
