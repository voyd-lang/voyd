import {
  grant,
  type OperationBinding,
  type OperationGrant,
} from "@voyd-lang/js-host";
import { matchesPageResponse } from "./page-response.js";
import { createVxDomRenderer, type RenderOptions } from "./dom.js";
import { decodeHydrationData, decodeVxSeed } from "./payload.js";
import type { VxAppRuntime, VxInput, VxRenderFrame } from "./types.js";

export { createVoydVxAppRuntime } from "./app-runtime.js";
export type {
  CreateVoydVxAppRuntimeOptions,
  VoydVxAppHost,
} from "./app-runtime.js";
export { createVxDomRenderer, renderVxNode } from "./dom.js";
export type { RenderOptions, VxDomRenderer } from "./dom.js";
export { decodeHydrationData, decodeVxSeed, type VxSeed } from "./payload.js";
export type * from "./types.js";

export type MountVxAppOptions<
  Model = unknown,
  Msg = unknown,
> = RenderOptions<Msg> & {
  container: Element;
  app?: VxAppRuntime<Model, Msg>;
  frame?: unknown;
};

export type MountedVxApp<Model = unknown, Msg = unknown> = {
  dispatch(message: Msg, input?: VxInput): Promise<void>;
  render(tree?: unknown): Promise<void>;
  idle(): Promise<void>;
  getSnapshot(): Model | VxRenderFrame | undefined;
  dispose(): void;
};

export async function mountVxApp<Model = unknown, Msg = unknown>(
  options: MountVxAppOptions<Model, Msg>,
): Promise<MountedVxApp<Model, Msg>> {
  return start(options, false);
}

export async function hydrateVxApp<Model = unknown, Msg = unknown>(
  options: MountVxAppOptions<Model, Msg> & {
    hydrationData?: string | VxRenderFrame;
  },
): Promise<MountedVxApp<Model, Msg>> {
  const { hydrationData } = options;
  const frame =
    options.frame ??
    (typeof hydrationData === "string"
      ? decodeHydrationData(hydrationData)
      : hydrationData);
  return start({ ...options, frame }, true);
}

async function start<Model, Msg>(
  options: MountVxAppOptions<Model, Msg>,
  hydrating: boolean,
): Promise<MountedVxApp<Model, Msg>> {
  const { app, container } = options;
  if (app && options.dispatch)
    throw new Error("Choose an app or a message dispatcher");
  const initial = options.frame ?? (await app?.render());
  if (initial === undefined)
    throw new Error("Expected a VX frame or application");
  let disposed = false;
  let pending = Promise.resolve();
  const renderer = createVxDomRenderer<Msg>(container, {
    ...options,
    dispatch,
  });
  const render = async (tree?: unknown): Promise<void> => {
    if (disposed) return;
    const next = tree ?? (await app?.render()) ?? renderer.getSnapshot();
    if (!disposed) renderer.render(next);
  };

  // Emit in input order, even if one update suspends. A rejected update is
  // observable by its caller and does not poison subsequent messages.
  function dispatch(
    message: Msg,
    input: VxInput = { event: "", value: "", checked: false },
  ): Promise<void> {
    const update = async () => {
      if (disposed) return;
      if (app) {
        await app.dispatch(message, input);
        await render();
      } else {
        await options.dispatch?.(message, input);
      }
    };
    pending = pending.then(update, update);
    return pending;
  }

  if (hydrating) renderer.hydrate(initial);
  else renderer.render(initial);

  return {
    dispatch,
    render,
    idle: () => pending,
    getSnapshot: () => (app ? app.getSnapshot() : renderer.getSnapshot()),
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.dispose();
      app?.dispose?.();
    },
  };
}

export type VoydHydrationRoot = { container: Element; hydrationData: string };

/** Match the server's non-executable JSON script by its container selector. */
export function readVoydHydrationRoot(
  selector = "#voyd-app",
  scope: ParentNode = document,
): VoydHydrationRoot {
  const scripts = scope.querySelectorAll<HTMLScriptElement>(
    'script[type="application/json"][data-voyd-hydration]',
  );
  const targets = Array.from(scripts).filter(
    (item) => item.dataset.voydHydration === selector,
  );
  const containers = scope.querySelectorAll(selector);
  if (targets.length !== 1 || containers.length !== 1) {
    throw new Error(
      "Expected one VX hydration script and container for " + selector,
    );
  }
  return {
    container: containers[0],
    hydrationData: targets[0].textContent ?? "",
  };
}

export { mountVxProgram, hydrateVxProgram } from "./managed/mount.js";
export type {
  VxProgram,
  MountVxProgramOptions,
  HydrateVxProgramOptions,
  MountedVxProgram,
} from "./managed/mount.js";
export type { Service as VxService } from "./managed/services.js";
export type { VxInvalidationSource } from "./managed/subscriptions.js";

type PageResult<T> =
  | { $variant: "Ok"; value: T }
  | { $variant: "Err"; error: string };

/** Connect the generated page operation to the cancellable, checked transport. */
export function pageRequests<T>(
  fetchPage: OperationBinding<[string], PageResult<T>>,
): OperationGrant {
  return grant.handler(fetchPage, async (control, path) =>
    control.resume(await fetchVxSeed(fetchPage, path, control.signal)),
  );
}

/** Read a subsequent page with the same value codec as the initial seed. */
export async function fetchVxSeed<T>(
  fetchPage: OperationBinding<[string], PageResult<T>>,
  path: string,
  signal?: AbortSignal,
): Promise<PageResult<T>> {
  try {
    const response = await fetch(
      "/__vx/seed?path=" + encodeURIComponent(path),
      {
        mode: "same-origin",
        redirect: "error",
        signal,
      },
    );
    if (!response.ok)
      throw new Error("Page request failed (" + response.status + ")");
    const seed = decodeVxSeed(await response.text());
    if (seed.version !== 1) throw new Error("Reload to update this page");
    const result = { $variant: "Ok" as const, value: seed.value };
    if (!matchesPageResponse(fetchPage.contract.result, result))
      throw new Error("Unexpected page response");
    return result as PageResult<T>;
  } catch (error) {
    return {
      $variant: "Err" as const,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
