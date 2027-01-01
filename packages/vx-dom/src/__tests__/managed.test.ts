// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createVxDomRenderer } from "../dom.js";
import type { Frame, Source } from "../host.js";
import { decodePresentation, type Route } from "../managed/frame.js";
import { nativeEvents } from "../managed/input.js";
import { createQueue } from "../managed/queue.js";
import {
  browserGrants,
  expandServices,
  type Service,
} from "../managed/services.js";
import { createSubscriptions } from "../managed/subscriptions.js";
import { element } from "./fixtures.js";

const options = {
  capture: false,
  passive: false,
  prevent_default: false,
  stop_propagation: false,
  capture_pointer: false,
};
const click = { event: "click", kind: "fixed", slot: 0, options };
const source: Source = {
  scope: "",
  key: "tick",
  kind: "interval",
  config: "",
  millis: 25,
  slot: 1,
};
function frame(listener = click, sources: Source[] = [source]): Frame {
  return {
    id: 1,
    version: 2,
    nodes: [
      {
        $variant: "Element",
        tag: "button",
        attrs: [],
        count: 1,
        listeners: [listener],
      },
      { $variant: "Text", value: "Count" },
    ],
    sources,
  };
}

afterEach(() => vi.restoreAllMocks());

it("rejects off-origin and normalized non-API writes before fetch", async () => {
  const fetch = vi.spyOn(window, "fetch");
  const [write] = browserGrants({
    container: document.body,
    services: expandServices(["api.write"]),
    changed: vi.fn(),
  });
  const [post] = write.operations;
  for (const path of [
    "https://elsewhere.test/api/tips",
    "/api/%2e%2e/private",
    "/api-other",
  ]) {
    const result = await post.handler(
      {
        operation: {
          id: post.id,
          label: "post",
          effect: write.id,
          mode: "resume",
          params: [],
          result: "",
        },
        span: { file: "", start: 0, end: 0 },
        signal: new AbortController().signal,
        resume: (value) => value,
        tail: vi.fn(),
        end: vi.fn(),
        exit: vi.fn(),
      },
      path,
      "{}",
    );
    expect(result).toMatchObject({
      $variant: "Err",
      error: "Expected a same-origin /api/ path",
    });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("grants exactly the requested browser operations", () => {
  function operations(...services: Service[]) {
    return browserGrants({
      container: document.body,
      services: expandServices(services),
      changed: vi.fn(),
    })
      .flatMap((group) => group.operations.map((op) => op.id))
      .sort();
  }
  const cases: [Service, string[]][] = [
    ["api.read", ["api_read.get"]],
    ["api.write", ["api_write.post"]],
    ["storage.read", ["storage.read"]],
    ["storage.write", ["storage.write", "storage.remove", "storage.clear"]],
    ["clipboard.read", ["clipboard.read"]],
    ["clipboard.write", ["clipboard.write"]],
    ["navigation.location", ["navigation.location"]],
    [
      "navigation.history",
      [
        "navigation.push",
        "navigation.replace",
        "navigation.hash",
        "navigation.go",
      ],
    ],
    ["navigation.external", ["navigation.external"]],
    ["canvas.draw", ["canvas.paint"]],
    ["canvas.measure", ["canvas.measure"]],
  ];
  expect(operations()).toEqual([]);
  for (const [service, ids] of cases)
    expect(operations(service), service).toEqual(
      ids.map((id) => "voyd.std.vx." + id).sort(),
    );
  expect(operations("routing")).toEqual(
    operations("navigation.location", "navigation.history"),
  );
  expect(operations("storage", "storage.read")).toEqual(
    operations("storage.read", "storage.write"),
  );
  expect(operations("canvas")).toEqual(
    operations("canvas.draw", "canvas.measure"),
  );
  expect(operations("clipboard")).toEqual(
    operations("clipboard.read", "clipboard.write"),
  );
  expect(expandServices(["time"])).not.toContain("timers");
  expect(operations("timers")).toEqual([]);
  expect(operations("time.sleep")).toEqual(["voyd.std.time.sleep"]);
  expect(operations("time.clock")).toEqual([
    "voyd.std.time.monotonic_now",
    "voyd.std.time.system_now",
  ]);
  expect(operations("time", "time.sleep")).toEqual(
    operations("time.clock", "time.sleep"),
  );
});

it("requires read access to observe location and storage changes", () => {
  for (const [kind, read, write] of [
    ["location", "navigation.location", "navigation.history"],
    ["storage", "storage.read", "storage.write"],
  ] as const) {
    const validate = (service: Service) =>
      createSubscriptions({
        container: document.body,
        queue: createQueue(8),
        services: new Set([service]),
        fail: vi.fn(),
      }).validate(frame(click, [{ ...source, kind }]));
    expect(() => validate(write)).toThrow("requires " + read);
    expect(() => validate(read)).not.toThrow();
  }
});

it("allows only named invalidations and sends no host data to the guest", async () => {
  const queue = createQueue(8);
  const fail = vi.fn();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((notify: () => void) => {
    notify();
    return unsubscribe;
  });
  const signals = Object.create({ inherited: { subscribe } });
  signals.auth = { subscribe };
  const subs = createSubscriptions({
    container: document.body,
    queue,
    services: new Set(),
    invalidations: signals,
    fail,
  });
  const auth = { ...source, key: "auth", kind: "invalidation", millis: 0 };
  for (const key of ["inherited", "constructor", "missing"])
    expect(() => subs.validate(frame(click, [{ ...auth, key }]))).toThrow(
      /Missing VX invalidation source/,
    );
  expect(() =>
    subs.validate(frame(click, [{ ...auth, config: "other" }])),
  ).toThrow(/configuration/);
  const initial = frame(click, [auth]);
  subs.validate(initial);
  queue.present(1);
  subs.commit(initial);
  expect(queue.stats().queued).toBe(1);
  expect((await queue.receive()).event).toMatchObject({
    frame: 1,
    data: { flag: true },
  });
  queue.present(2);
  subs.commit({ ...frame(click, [{ ...auth, slot: 2 }]), id: 2 });
  expect(subscribe).toHaveBeenCalledOnce();
  const notify = subscribe.mock.calls[0][0];
  Reflect.apply(notify, undefined, ["private data"]);
  expect((await queue.receive()).event).toEqual({
    $variant: "Control",
    frame: 2,
    slot: 2,
    data: {
      input: { event: "invalidation", value: "", checked: false },
      flag: false,
    },
  });
  queue.present(3);
  subs.commit({ ...frame(click, []), id: 3 });
  notify();
  subs.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(queue.stats().queued).toBe(0);
  expect(fail).not.toHaveBeenCalled();
});

it("retires every invalidation listener if a provider fails during cleanup", () => {
  const queue = createQueue(8);
  const unsubscribe = vi.fn();
  const subs = createSubscriptions({
    container: document.body,
    queue,
    services: new Set(),
    invalidations: {
      broken: {
        subscribe: () => () => {
          throw new Error("Broken provider");
        },
      },
      auth: { subscribe: () => unsubscribe },
    },
    fail: vi.fn(),
  });
  const event = { ...source, kind: "invalidation", millis: 0 };
  const initial = frame(click, [
    { ...event, key: "broken" },
    { ...event, key: "auth", slot: 2 },
  ]);
  subs.validate(initial);
  queue.present(1);
  subs.commit(initial);
  expect(() => subs.dispose()).toThrow(AggregateError);
  expect(subs.size()).toBe(0);
  subs.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("requires an ordered presentation with a complete tree and contiguous handler slots", () => {
  const valid = frame();
  expect(decodePresentation(valid, 0)).toMatchObject({
    tag: "button",
    events: [{ message: { frame: 1, slot: 0 } }],
  });
  expect(() => decodePresentation(valid, 1)).toThrow(/next/);
  expect(() => decodePresentation({ ...valid, version: 1 }, 0)).toThrow(
    /version/,
  );
  expect(() =>
    decodePresentation({ ...valid, nodes: valid.nodes.slice(0, 1) }, 0),
  ).toThrow(/child count/);
  expect(() =>
    decodePresentation(
      { ...valid, nodes: [...valid.nodes, ...valid.nodes] },
      0,
    ),
  ).toThrow(/Extra/);
  expect(() => decodePresentation(frame({ ...click, slot: 2 }), 0)).toThrow(
    /event slot/,
  );
  expect(() =>
    decodePresentation(frame(click, [{ ...source, slot: 0 }]), 0),
  ).toThrow(/subscription slot/);
  expect(() =>
    decodePresentation(frame(click, [source, { ...source, slot: 2 }]), 0),
  ).toThrow(/duplicate/);
  expect(() =>
    decodePresentation(frame(click, [{ ...source, key: "" }]), 0),
  ).toThrow(/Empty/);
  expect(() =>
    decodePresentation(
      frame(click, [source, { ...source, slot: 2, scope: "child" }]),
      0,
    ),
  ).not.toThrow();
});

it("checks the snapshot family, tag and synchronous event options before a DOM commit", () => {
  for (const invalid of [
    { ...click, kind: "link" },
    { ...click, kind: "keyboard" },
    { ...click, event: "focus", kind: "input" },
    { ...click, options: { ...options, passive: true, prevent_default: true } },
    { ...click, options: { ...options, capture_pointer: true } },
  ])
    expect(() => decodePresentation(frame(invalid), 0)).toThrow(TypeError);
});

it("keeps native capture, cancellation and propagation decisions on the event stack", async () => {
  const container = document.createElement("main");
  const queue = createQueue(10);
  queue.present(1);
  const renderer = createVxDomRenderer<Route>(container, {
    native: nativeEvents(queue),
  });
  const outer = { ...click, frame: 1, options: { ...options, capture: true } };
  const inner = {
    ...click,
    frame: 1,
    slot: 1,
    kind: "pointer",
    options: { ...options, prevent_default: true, stop_propagation: true },
  };
  const bubble = vi.fn();
  container.addEventListener("click", bubble);
  renderer.render(
    element("div", {
      events: [{ event: "click", message: outer }],
      children: [
        element("span", { events: [{ event: "click", message: inner }] }),
      ],
    }),
  );
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    shiftKey: true,
    clientX: 17,
  });
  const target = container.querySelector("span")!;
  expect(target.dispatchEvent(event)).toBe(false);
  expect(bubble).not.toHaveBeenCalled();
  expect((await queue.receive()).event).toMatchObject({ slot: 0 });
  expect((await queue.receive()).event).toMatchObject({
    slot: 1,
    data: { pointer: { client_x: 17, modifiers: { shift: true } } },
  });
  renderer.render(element("div"));
  expect(renderer.listenerCount()).toBe(0);
  target.click();
  expect(queue.stats().queued).toBe(0);
  renderer.dispose();
});

it("intercepts only unmodified internal navigation and leaves downloads alone", () => {
  const queue = createQueue(8);
  queue.present(1);
  const events = nativeEvents(queue);
  const route = { ...click, kind: "link", frame: 1 };
  function visit(href: string, init: MouseEventInit = {}, download = false) {
    const node = document.createElement("a");
    node.href = href;
    if (download) node.download = "file";
    const event = new MouseEvent("click", { cancelable: true, ...init });
    events.emit(
      route,
      node,
      { event: "click", checked: false, value: "" },
      event,
    );
    return event.defaultPrevented;
  }
  expect(visit("/notes")).toBe(true);
  expect(visit("/notes", { ctrlKey: true })).toBe(false);
  expect(visit("/notes", { button: 1 })).toBe(false);
  expect(visit("/notes", {}, true)).toBe(false);
  expect(visit("https://external.example/page")).toBe(false);
  expect(queue.stats().queued).toBe(1);
});

it("updates a source's decoder without resetting the clock, and retires replaced callbacks", async () => {
  const queue = createQueue(8);
  const fail = vi.fn();
  const subs = createSubscriptions({
    container: document.body,
    queue,
    services: new Set(["timers"]),
    fail,
  });
  const interval = vi.spyOn(window, "setInterval");
  const clear = vi.spyOn(window, "clearInterval");
  const first = frame(click, [{ ...source, millis: 60_000 }]);
  const next = {
    ...first,
    id: 2,
    sources: [{ ...source, slot: 3, millis: 60_000 }],
  };
  try {
    expect(() =>
      subs.validate(frame(click, [{ ...source, kind: "resize" }])),
    ).toThrow(/window/);
    expect(() =>
      subs.validate(frame(click, [{ ...source, millis: 0 }])),
    ).toThrow(/positive/);
    subs.validate(first);
    queue.present(1);
    subs.commit(first);
    const emit = interval.mock.calls[0][0] as () => void;
    queue.present(2);
    subs.commit(next);
    expect(interval).toHaveBeenCalledTimes(1);
    emit();
    expect((await queue.receive()).event).toMatchObject({ frame: 2, slot: 3 });
    subs.commit({ ...first, id: 3, sources: [{ ...source, millis: 65_000 }] });
    expect(interval).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenCalledTimes(1);
    emit();
    expect(queue.stats().queued).toBe(0);
    expect(fail).not.toHaveBeenCalled();
  } finally {
    subs.dispose();
  }
  expect(clear).toHaveBeenCalledTimes(2);
});

it("coalesces animation samples only, preserving the order of intervening controls", async () => {
  const queue = createQueue(2);
  const data = { input: { event: "animation", value: "", checked: false } };
  queue.present(1);
  queue.control({ frame: 1, slot: 1, data }, { lossy: "animation" });
  queue.control({ frame: 1, slot: 2, data });
  queue.present(2);
  expect(queue.acknowledge()).toEqual([]);
  queue.control({ frame: 2, slot: 1, data }, { lossy: "animation" });
  expect(await queue.receive()).toMatchObject({
    event: { slot: 2, frame: 1 },
    last: true,
  });
  expect(await queue.receive()).toMatchObject({
    event: { slot: 1, frame: 2 },
    last: false,
  });
  expect(queue.stats()).toMatchObject({ retainedFrames: 1, queued: 0 });
  const pending = queue.receive();
  queue.close();
  expect((await pending).event.$variant).toBe("Stop");
});
