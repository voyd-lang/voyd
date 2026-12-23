import {
  type CompileOptions,
  createCore,
  type CreateSdkOptions,
  type VoydSdk,
} from "./shared.js";
import { loadMemorySources } from "./sources.js";

export const createSdk = (options: CreateSdkOptions = {}): VoydSdk =>
  createCore(loadMemorySources, options);

export const compile = (
  source: string,
  options: Omit<CompileOptions, "source"> = {},
) => createSdk().compile({ ...options, source });

export { parse } from "@voyd-lang/compiler";
export type * from "./shared.js";
export { VoydPanic, restrictVoydPackageAdapter } from "./shared.js";
