import type { VoydSdk } from "./shared.js";
import type {
  ServeWebAppOptions,
  ServeWebAppResult,
  ServeWebModuleOptions,
} from "./web.js";

export function webHost<A>(compile: VoydSdk<A>["compile"]) {
  return {
    serveWebModule,
    async serveWebApp(
      request: ServeWebAppOptions,
    ): Promise<ServeWebAppResult<A>> {
      const { serveWebApp } = await import("./web.js");
      return serveWebApp(request, compile);
    },
  };
}

export async function serveWebModule(options: ServeWebModuleOptions) {
  const { serveWebModule } = await import("./web.js");
  return serveWebModule(options);
}
