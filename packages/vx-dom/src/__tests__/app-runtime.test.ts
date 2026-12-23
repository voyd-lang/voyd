// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createVoydVxAppRuntime, mountVxApp } from "../browser.js";
import { button } from "./fixtures.js";

describe("VX app host calls", () => {
  it("orders updates and waits for a render before processing the next message", async () => {
    const container = document.createElement("main");
    const run = vi.fn(
      async ({ entryName, args }: { entryName: string; args: unknown[] }) => {
        await Promise.resolve();
        return entryName === "step"
          ? Number(args[0]) + Number(args[1])
          : button(1, String(args[0]));
      },
    );
    const app = createVoydVxAppRuntime({
      host: { run },
      initialModel: 0,
      withEvent: true,
      exports: { update: "step" },
    });
    const mounted = await mountVxApp({ app, container });
    const action = container.querySelector("button")!;
    action.click();
    action.click();
    await mounted.idle();
    expect(container.textContent).toBe("2");
    expect(mounted.getSnapshot()).toBe(2);
    expect(run.mock.calls.map(([call]) => call.entryName)).toEqual([
      "view",
      "step",
      "view",
      "step",
      "view",
    ]);
    expect(run.mock.calls[3][0].args).toEqual([
      1,
      1,
      expect.objectContaining({ event: "click" }),
    ]);
    mounted.dispose();
  });

  it("keeps state on rejection, recovers and ignores completion after disposal", async () => {
    const container = document.createElement("main");
    const deferred = Promise.withResolvers<number>();
    const run = vi.fn(
      async ({ entryName, args }: { entryName: string; args: unknown[] }) => {
        if (entryName === "view") return button("go", String(args[0]));
        if (args[1] === "bad") throw new Error("bad update");
        if (args[1] === "wait") return deferred.promise;
        return 1;
      },
    );
    const app = createVoydVxAppRuntime({ host: { run }, initialModel: 0 });
    const mounted = await mountVxApp({ app, container });
    await expect(mounted.dispatch("bad")).rejects.toThrow("bad update");
    expect(mounted.getSnapshot()).toBe(0);
    await mounted.dispatch("go");
    expect(mounted.getSnapshot()).toBe(1);
    const pending = mounted.dispatch("wait");
    await Promise.resolve();
    mounted.dispose();
    deferred.resolve(9);
    await pending;
    expect(mounted.getSnapshot()).toBe(1);
    expect(container.innerHTML).toBe("");
  });
});
