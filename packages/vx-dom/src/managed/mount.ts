import {
  grant,
  runManaged,
  CancelledRunError,
  type RuntimeClock,
  type ManagedRun,
  type RunOptions,
  type RunStats,
} from "@voyd-lang/js-host";
import { decodeVxSeed, type VxSeed } from "../payload.js";
import { Ui } from "../host.js";
import { createVxDomRenderer } from "../dom.js";
import type { HydrationMismatchHandler } from "../types.js";
import { decodePresentation, type Route } from "./frame.js";
import { nativeEvents } from "./input.js";
import { createBarrier, createQueue } from "./queue.js";
import {
  expandServices,
  browserGrants,
  type ApiErrorHandlers,
  type Service,
} from "./services.js";
import {
  createSubscriptions,
  type VxInvalidationSource,
} from "./subscriptions.js";

export type VxProgram = { runManaged(options: RunOptions): ManagedRun };
export type MountVxProgramOptions = Omit<RunOptions, "entryName"> &
  ApiErrorHandlers & {
    container: Element;
    program: VxProgram | Uint8Array | WebAssembly.Module;
    entryName?: string;
    services?: readonly Service[];
    /** Named change signals for sub::invalidations. Supply read grants separately. */
    invalidations?: Readonly<Record<string, VxInvalidationSource>>;
    clock?: RuntimeClock;
    capacity?: number;
    allowImages?: boolean;
    onError?: (error: unknown) => void;
  };
export type HydrateVxProgramOptions = Omit<MountVxProgramOptions, "args"> & {
  version: number;
  seed: VxSeed | string;
  onHydrationMismatch?: HydrationMismatchHandler;
};
export type MountedVxProgram = {
  /** Resolves after the first committed presentation. */
  ready: Promise<void>;
  /** Resolves on disposal. Unexpected failures reject this promise. */
  outcome: Promise<void>;
  /** Wait until the owner asks for more input. Does not join sleeping work. */
  idle(): Promise<void>;
  stats(): Readonly<
    RunStats & {
      frame: number;
      queued: number;
      highWaterMark: number;
      retainedFrames: number;
      listeners: number;
      subscriptions: number;
    }
  >;
  dispose(): Promise<void>;
};

export function mountVxProgram(
  options: MountVxProgramOptions,
): MountedVxProgram {
  return start(options);
}

export function hydrateVxProgram(
  options: HydrateVxProgramOptions,
): MountedVxProgram {
  const { version, entryName = "restore", onHydrationMismatch } = options;
  const seed = decodeVxSeed(options.seed);
  if (seed.version !== version)
    throw new TypeError("Incompatible VX application seed");
  return start(
    { ...options, entryName, args: [seed.value] },
    { onHydrationMismatch },
  );
}

const owners = new WeakSet<Element>();

function start(
  options: MountVxProgramOptions,
  hydration?: { onHydrationMismatch?: HydrationMismatchHandler },
): MountedVxProgram {
  const { container, program, capacity = 1024, entryName = "main" } = options;
  if (owners.has(container)) throw new Error("VX container is already mounted");
  const services = expandServices(options.services);
  const queue = createQueue(capacity);
  const barrier = createBarrier();
  const subscriptions = createSubscriptions({
    container,
    queue,
    services,
    invalidations: options.invalidations,
    fail,
  });
  const renderer = createVxDomRenderer<Route>(container, {
    native: nativeEvents(queue),
    allowImages: options.allowImages,
    onError: fail,
    onHydrationMismatch: hydration?.onHydrationMismatch,
  });
  const first = Promise.withResolvers<void>();
  let disposed = false;
  let closed = false;
  let error: unknown;
  let cleanupError: unknown;
  let current = 0;
  let run: ManagedRun;
  function close() {
    if (closed) return;
    closed = true;
    queue.close();
    barrier.close();
    try {
      subscriptions.dispose();
    } catch (reason) {
      cleanupError = reason;
    }
    if (disposed && current) renderer.dispose();
    else renderer.detach();
    owners.delete(container);
  }
  function fail(reason: unknown) {
    if (closed) return;
    error = reason;
    run.cancel(reason);
    close();
  }

  const grants = [
    Ui.present((frame) => {
      if (closed) throw new Error("VX presentation after shutdown");
      const root = decodePresentation(frame, current);
      subscriptions.validate(frame);
      queue.present(frame.id);
      if (!current && hydration) renderer.hydrate(root);
      else renderer.render(root);
      subscriptions.commit(frame);
      current = frame.id;
      first.resolve();
      return queue.acknowledge();
    }),
    Ui.receive(queue.receive),
    grant.handler(Ui.wait, async (control, frame) => {
      if (frame < 1 || frame > current + 1)
        throw new Error("Unknown VX task frame");
      await barrier.wait(frame, control.signal);
      return control.resume();
    }),
    Ui.release((frame) => {
      if (frame !== current) throw new Error("Uncommitted VX task frame");
      barrier.release(frame);
    }),
    Ui.ready((token) => {
      // A failing child cannot wake its owner again if the queue overflowed.
      try {
        queue.ready(token);
      } catch (reason) {
        fail(reason);
      }
    }),
    ...browserGrants({
      container,
      services,
      changed: subscriptions.changed,
      onUnauthorized: options.onUnauthorized,
      onForbidden: options.onForbidden,
      clock: options.clock,
    }),
    ...(options.grants ?? []),
  ];

  const request: RunOptions = {
    entryName,
    args: options.args,
    argsFormat: options.argsFormat,
    grants,
    isolation: options.isolation,
    limits: options.limits,
    signal: options.signal,
    onDetachedFailure: options.onDetachedFailure,
  };
  owners.add(container);
  try {
    run =
      "runManaged" in program
        ? program.runManaged(request)
        : runManaged({ ...request, wasm: program });
  } catch (reason) {
    close();
    throw reason;
  }
  const outcome = run.outcome
    .then(() => {
      if (!disposed && !current)
        throw new Error("VX entry returned without presenting a view");
    })
    .catch((reason) => {
      if (
        disposed &&
        reason instanceof CancelledRunError &&
        !reason.suppressed.length
      )
        return;
      throw error ?? reason;
    })
    .finally(close)
    .then(() => {
      // If the run itself failed, preserve that original error.
      if (cleanupError) throw cleanupError;
    });
  // Both promises remain observable even when the caller only uses onError.
  void first.promise.catch(() => {});
  void outcome.then(
    () => {
      if (!current)
        first.reject(new CancelledRunError("VX disposed before startup"));
    },
    (reason) => {
      first.reject(reason);
      options.onError?.(reason);
    },
  );

  return {
    ready: first.promise,
    outcome,
    async idle() {
      await first.promise;
      await queue.idle();
      if (closed) await outcome;
    },
    stats: () => ({
      ...run.stats(),
      ...queue.stats(),
      listeners: renderer.listenerCount(),
      subscriptions: subscriptions.size(),
    }),
    dispose() {
      if (!closed) {
        disposed = true;
        run.cancel("VX disposed");
        close();
      }
      return outcome;
    },
  };
}
