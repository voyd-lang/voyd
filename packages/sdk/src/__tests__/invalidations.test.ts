import { afterEach, expect, it, vi } from "vitest";
import { browserInvalidations } from "@voyd-lang/sdk/browser";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

class TestChannel {
  onmessage?: (event: { data: unknown }) => void;
  postMessage = vi.fn();
  close = vi.fn();
}

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const bus = new TestChannel();
  const win = Object.assign(new EventTarget(), {
    BroadcastChannel: class {
      constructor() {
        return bus;
      }
    },
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("window", win);
  return { source: browserInvalidations("viewer"), bus, win };
}

it("revalidates on focus, BFCache restore, peer changes and expiry without feedback loops", async () => {
  const { source, bus, win } = setup();
  const notify = vi.fn();
  const unsubscribe = source.subscribe(notify);
  source.invalidate();
  win.dispatchEvent(new Event("focus"));
  win.dispatchEvent(new Event("pageshow"));
  win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  bus.onmessage?.({ data: { user: "forged" } });
  bus.onmessage?.({ data: "invalidate" });
  source.expiry(Date.now() + 100);
  await vi.advanceTimersByTimeAsync(101);
  expect(notify.mock.calls).toEqual([[], [], [], [], []]);
  expect(bus.postMessage.mock.calls).toEqual([["invalidate"]]);
  expect(source.version).toBe(4);
  unsubscribe();
  expect(bus.close).toHaveBeenCalledTimes(1);
  win.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  expect(notify).toHaveBeenCalledTimes(5);
  source.dispose();
});

it("keeps local invalidations working if broadcast is blocked and cancels queued events on disposal", async () => {
  const { source, bus } = setup();
  const notify = vi.fn();
  bus.postMessage.mockImplementation(() => {
    throw new Error("blocked");
  });
  source.subscribe(notify);
  source.invalidate();
  await Promise.resolve();
  expect(notify).toHaveBeenCalledTimes(1);
  source.invalidate();
  source.expiry(Date.now() + 100);
  source.dispose();
  await vi.advanceTimersByTimeAsync(101);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(() => source.subscribe(notify)).toThrow(/disposed/);
});
