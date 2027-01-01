import type { Frame, Snapshot, Source } from "../host.js";
import { sourceId } from "./frame.js";
import { keyboard } from "./input.js";
import { browserWindow, locationOf, type BrowserWindow } from "./platform.js";
import type { Queue } from "./queue.js";
import type { Service } from "./services.js";

/** A host-owned, payload-free signal. The mount owns only its subscription. */
export type VxInvalidationSource = {
  subscribe(listener: () => void): () => void;
};

type Context = {
  container: Element;
  queue: Queue;
  services: ReadonlySet<Service>;
  invalidations?: Readonly<Record<string, VxInvalidationSource>>;
  fail(error: unknown): void;
};
type Entry = {
  frame: number;
  source: Source;
  dispose(): void;
  changed?(): void;
};

export function createSubscriptions({
  container,
  queue,
  services,
  invalidations,
  fail,
}: Context) {
  const win = browserWindow(container);
  // Snapshot the mount's allowlist. Never resolve a guest key on a prototype.
  const signals = new Map(Object.entries(invalidations ?? {}));
  const active = new Map<string, Entry>();
  return {
    validate(frame: Frame) {
      for (const { kind, key, millis, config } of frame.sources) {
        if (kind === "invalidation") {
          if (typeof signals.get(key)?.subscribe !== "function")
            throw new Error("Missing VX invalidation source " + key);
          if (config || millis !== 0)
            throw new TypeError("Invalid VX invalidation configuration");
          continue;
        }
        const service = required.get(kind);
        if (!service || !services.has(service))
          throw new Error(
            "VX subscription " +
              kind +
              " requires " +
              (service ?? "a supported source"),
          );
        if (kind === "interval" && millis < 1)
          throw new RangeError("Expected a positive VX interval");
        if ((kind === "media" || kind === "broadcast") && !config)
          throw new TypeError("Expected a configuration for VX " + kind);
        if (kind === "media" && !win.matchMedia)
          throw new Error("Media queries unavailable");
        if (kind === "broadcast" && !win.BroadcastChannel)
          throw new Error("Broadcast channels unavailable");
        if (kind === "animation" && !win.requestAnimationFrame)
          throw new Error("Animation frames unavailable");
      }
    },
    commit(frame: Frame) {
      const next = new Map(
        frame.sources.map((source) => [sourceId(source), source]),
      );
      for (const [id, entry] of active) {
        const source = next.get(id);
        if (source && sameSource(entry.source, source)) {
          entry.frame = frame.id;
          entry.source = source;
          next.delete(id);
        } else {
          active.delete(id);
          entry.dispose();
        }
      }
      for (const [id, source] of next) {
        const entry: Entry = { frame: frame.id, source, dispose() {} };
        const enqueue = (payload: Omit<Snapshot, "input">) => {
          if (active.get(id) !== entry) return;
          const {
            frame,
            source: { kind, slot },
          } = entry;
          const data = {
            input: { event: kind, value: "", checked: false },
            ...payload,
          };
          queue.control(
            { frame, slot, data },
            kind === "animation" ? { lossy: id } : undefined,
          );
        };
        const emit = (payload: Omit<Snapshot, "input"> = {}) => {
          try {
            enqueue(payload);
          } catch (error) {
            fail(error);
          }
        };
        if (source.kind === "invalidation") {
          // Subscribe before the first notification. A source that calls back
          // synchronously during setup is covered by that initial refresh.
          entry.dispose = signals
            .get(source.key)!
            .subscribe(() => emit({ flag: false }));
          active.set(id, entry);
          enqueue({ flag: true });
          continue;
        }
        entry.dispose = subscribe(win, entry, emit);
        active.set(id, entry);
      }
    },
    changed() {
      for (const entry of active.values()) entry.changed?.();
    },
    dispose() {
      const entries = [...active.values()];
      active.clear();
      const errors: unknown[] = [];
      for (const entry of entries) {
        try {
          entry.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length)
        throw new AggregateError(errors, "VX subscription cleanup failed");
    },
    size: () => active.size,
  };
}

const required = new Map<string, Service>([
  ["interval", "timers"],
  ["animation", "timers"],
  ["keydown", "keyboard"],
  ["keyup", "keyboard"],
  ["resize", "window"],
  ["focus", "window"],
  ["online", "window"],
  ["visibility", "window"],
  ["media", "window"],
  ["location", "navigation.location"],
  ["storage", "storage.read"],
  ["broadcast", "channels"],
]);

function sameSource(a: Source, b: Source) {
  return a.kind === b.kind && a.millis === b.millis && a.config === b.config;
}

function subscribe(
  win: BrowserWindow,
  entry: Entry,
  emit: (payload?: Omit<Snapshot, "input">) => void,
) {
  const { kind, config, millis } = entry.source;
  const listen = (
    types: string[],
    fn: (event: Event) => void,
    target: EventTarget = win,
  ) => {
    for (const type of types) target.addEventListener(type, fn);
    return () => {
      for (const type of types) target.removeEventListener(type, fn);
    };
  };
  switch (kind) {
    case "interval": {
      const timer = win.setInterval(() => emit(), millis);
      return () => win.clearInterval(timer);
    }
    case "animation": {
      let id: number;
      const tick = (timestamp: number) => {
        id = win.requestAnimationFrame(tick);
        emit({ timestamp });
      };
      id = win.requestAnimationFrame(tick);
      return () => win.cancelAnimationFrame(id);
    }
    case "keydown":
    case "keyup":
      return listen([kind], (e) =>
        emit({ keyboard: keyboard(e as KeyboardEvent) }),
      );
    case "visibility":
      return listen(
        ["visibilitychange"],
        () => emit({ flag: !win.document.hidden }),
        win.document,
      );
    case "online":
      return listen(["online", "offline"], (e) =>
        emit({ flag: e.type === "online" }),
      );
    case "focus":
      return listen(["focus", "blur"], (e) =>
        emit({ flag: e.type === "focus" }),
      );
    case "resize":
      return listen(["resize"], () =>
        emit({ size: { width: win.innerWidth, height: win.innerHeight } }),
      );
    case "media": {
      const query = win.matchMedia(config);
      return listen(["change"], () => emit({ flag: query.matches }), query);
    }
    case "location": {
      let previous = win.location.href;
      entry.changed = () => {
        const location = locationOf(win);
        if (previous !== location.href) {
          previous = location.href;
          emit({ location });
        }
      };
      return listen(["popstate", "hashchange"], entry.changed);
    }
    case "storage":
      return listen(["storage"], (event) => {
        const e = event as StorageEvent;
        emit({
          storage: {
            area: e.storageArea === win.sessionStorage ? "session" : "local",
            ...(e.key === null ? {} : { key: e.key }),
            ...(e.oldValue === null ? {} : { previous: e.oldValue }),
            ...(e.newValue === null ? {} : { value: e.newValue }),
          },
        });
      });
    case "broadcast": {
      const channel = new win.BroadcastChannel(config);
      channel.onmessage = ({ data }) => {
        if (typeof data === "string") emit({ text: data });
      };
      return () => channel.close();
    }
    default:
      throw new Error("Unknown VX subscription " + kind);
  }
}
