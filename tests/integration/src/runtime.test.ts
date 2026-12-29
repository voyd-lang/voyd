import { sdk } from "../../sdk.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  grant,
  VoydExit,
  type CompileSuccessResult,
  type EffectHandler,
} from "@voyd-lang/sdk";
import {
  CancelledRunError,
  createDeterministicRuntime,
  defineVoydPackageAdapter,
  UnhandledCapabilityError,
  VoydDataError,
  VoydPanic,
  type EffectControl,
} from "@voyd-lang/sdk/js-host";

// The standalone Wasmtime driver compiles this same boundary fixture.
const entryPath = fileURLToPath(
  new URL("../fixtures/runtime/src/main.voyd", import.meta.url),
);
const source = readFileSync(entryPath, "utf8");

// Resuming into a non-tail clause needs a real delimited continuation even
// though all operations are handled locally.
const sharedUpdate = `
trait Checkpoint
  resume fn pause(self) -> i32

fn checkpoint() -> i32
  try
    Checkpoint::pause() + 3
  Checkpoint::pause(resume):
    let result = resume(1)
    result + 2

pub fn main() -> i32
  let cell = Ref(0)
  cell.update() do(~n):
    n = checkpoint()
  cell.get()
`;

it.each([false, true])(
  "checks the capability IDs of independently compiled adapter signatures (optimize=%s)",
  async (optimize) => {
    const interfaceId = "tests:runtime/service@1";
    const compile = async (auth: string, row: string) => {
      const result = await sdk.compile({
        source: `
@effect(id: "${auth}")
pub trait Auth
  @operation(id: "tests.auth.verify")
  fn verify(self, value: String) -> bool

@effect(id: "tests.audit")
pub trait Audit

@external(id: "${interfaceId}")
pub fn send(value: String): (${row}) -> String
`,
        optimize,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      return result;
    };
    const published = await compile("tests.restricted", "Auth, Audit");
    const reordered = await compile("tests.restricted", "Audit, Auth");
    const changed = await compile("tests.allowed", "Auth, Audit");
    expect(published.external.functions[0]?.capabilities).toEqual([
      "tests.audit",
      "tests.restricted",
    ]);
    expect(reordered.external.functions).toEqual(published.external.functions);

    expect(published.external.functions[0]?.operations).toEqual([
      {
        id: "tests.auth.verify",
        effect: "tests.restricted",
        params: [{ kind: "string" }],
        result: { kind: "bool" },
      },
    ]);
    const calls: string[] = [];
    const adapter = defineVoydPackageAdapter(
      {
        abiVersion: 1,
        packageName: "tests-service",
        // A platform provider does not use the portable operation table.
        functions: published.external.functions.map(
          ({ operations: _operations, ...fn }) => fn,
        ),
      },
      {
        [interfaceId]: {
          send(value: string) {
            calls.push(value);
            return value;
          },
        },
      },
    );
    const run = async (
      program: CompileSuccessResult<unknown>,
      capabilities: string[],
    ) =>
      program.run({
        entryName: "send",
        args: ["message"],
        grants: [grant.external("send", adapter, { capabilities })],
      });

    await expect(
      run(changed, ["tests.audit", "tests.allowed"]),
    ).rejects.toThrow(/Missing capability/);
    await expect(
      run(changed, ["tests.restricted", "tests.allowed", "tests.audit"]),
    ).rejects.toThrow(/Adapter contract mismatch/);
    await expect(run(reordered, ["tests.audit"])).rejects.toThrow(
      /Missing capability tests.restricted/,
    );
    await expect(
      published.run({
        entryName: "send",
        args: ["unreachable"],
        grants: [
          grant.adapter(
            { ...adapter, transport: "component" },
            { capabilities: ["tests.audit", "tests.restricted"] },
          ),
        ],
      }),
    ).rejects.toThrow(/Adapter contract mismatch/);
    expect(calls).toEqual([]);
    await expect(
      run(reordered, ["tests.restricted", "tests.audit"]),
    ).resolves.toBe("message");
    await expect(
      run(published, ["tests.audit", "tests.restricted"]),
    ).resolves.toBe("message");
    expect(calls).toEqual(["message", "message"]);
  },
);

describe.each([false, true])(
  "runtime across Wasm (optimize=%s)",
  (optimize) => {
    let program: CompileSuccessResult<unknown>;
    beforeAll(async () => {
      const result = await sdk.compile({
        entryPath,
        optimize,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      program = result;
    });

    it("preserves the distinct scalar representations of an operation and validates replies", async () => {
      const large = 2n ** 60n + 1n;
      const run = (reply: unknown) =>
        program.run({
          entryName: "measure",
          args: [true, large, 1 / 3, -0],
          grants: [
            grant.handler("format.measure", async (control, ...args) => {
              expect(args).toEqual([true, large, Math.fround(1 / 3), -0]);
              return control.tail(reply);
            }),
          ],
        });
      await expect(run(large)).resolves.toBe(large);
      await expect(run(2n ** 63n)).rejects.toBeInstanceOf(VoydDataError);
    });

    it("distinguishes same-named modules and overloads, including source locations", async () => {
      const trace: unknown[] = [];
      const handler =
        (answer: number): EffectHandler =>
        (control, value) => {
          const { operation, span, ...continuation } = control;
          expect(continuation.signal).toBe(control.signal);
          expect(span.file).toMatch(/main\.voyd$/);
          trace.push([
            operation.id,
            operation.effect,
            value,
            source.slice(span.start, span.end),
          ]);
          return control.tail(answer);
        };
      const grants = [
        grant.handler("meter.left", handler(5)),
        grant.handler("meter.right", handler(8)),
        grant.handler("format.int", handler(13)),
        grant.handler("format.text", handler(21)),
      ];
      expect(await program.run({ entryName: "collect", grants })).toBe(34);
      expect(trace).toEqual([
        ["meter.left", "voyd.tests.left", 3, "Left::read(3)"],
        ["meter.right", "voyd.tests.right", 5, "Right::read(a)"],
        ["format.int", "voyd.tests.format", 8, "Format::show(b)"],
        ["format.text", "voyd.tests.format", "ok", 'Format::show("ok")'],
      ]);
      await expect(
        program.run({
          entryName: "collect",
          grants: [grant.handler("read", handler(0))],
        }),
      ).rejects.toMatchObject({ name: "UnhandledCapabilityError" });
      expect(trace).toHaveLength(4);
    });

    it.each([
      ["forwarded", 42],
      ["abandon", 14],
    ] as const)(
      "waits inside both clause modes without replay, then releases access (%s)",
      async (entryName, expected) => {
        const trace: unknown[] = [];
        const handler =
          (answer: number): EffectHandler =>
          async (control, value) => {
            trace.push([control.operation.mode, value]);
            await Promise.resolve();
            return control.resume(answer);
          };
        const run = program.runManaged({
          entryName,
          grants: [
            grant.handler("database.lookup", handler(10)),
            grant.handler("database.query", handler(8)),
          ],
        });
        await expect(run.outcome).resolves.toBe(expected);
        expect(trace).toEqual([
          ["tail", 2],
          ["resume", 12],
        ]);
        expect(run.stats().pendingContinuations).toBe(0);
      },
    );

    it("requires grants and validates responses before resuming", async () => {
      await expect(
        program.run({ entryName: "terminal" }),
      ).rejects.toBeInstanceOf(UnhandledCapabilityError);
      await expect(
        program.run({
          entryName: "terminal",
          grants: [
            grant.handler("database.query", (control) => control.resume("bad")),
          ],
        }),
      ).rejects.toBeInstanceOf(VoydDataError);
    });

    it("awaits another realm's handler without treating tagged objects as promises", async () => {
      const run = (lookup: EffectHandler) =>
        program.run({
          entryName: "terminal",
          grants: [
            grant.handler("database.query", (control) => control.resume(41)),
            grant.handler("database.lookup", lookup),
          ],
        });
      const handler: EffectHandler = runInNewContext(
        "(async (control, n) => { await 0; return control.tail(n + 1) })",
      );
      await expect(run(handler)).resolves.toBe(42);
      let called = false;
      await expect(
        run((control) => ({
          [Symbol.toStringTag]: "Promise",
          then(resolve: (answer: unknown) => void) {
            called = true;
            resolve(control.tail(42));
          },
        })),
      ).rejects.toThrow(/continuation/);
      expect(called).toBe(false);
    });

    it("ends a computation once and rejects stale response tokens in another run", async () => {
      let saved: unknown;
      const run = (handler: EffectHandler) =>
        program.run({
          entryName: "terminal",
          grants: [grant.handler("database.query", handler)],
        });
      await expect(
        run((control) => {
          saved = control.end(71);
          expect(() => control.resume(2)).toThrow(/continuation/);
          return saved;
        }),
      ).resolves.toBe(71);
      await expect(run(() => saved)).rejects.toThrow(/continuation/);
    });

    it("drains attached and detached tasks before delivering an exit to the embedder", async () => {
      for (const detached of [false, true]) {
        const lines: string[] = [];
        const run = program.runManaged({
          entryName: "exit_child",
          args: [detached],
          isolation: detached ? "worker" : undefined,
          grants: [
            grant.exit(),
            grant.stderr(async (text) => {
              await Promise.resolve();
              lines.push(text);
            }),
          ],
        });
        await expect(run.outcome).rejects.toBeInstanceOf(VoydExit);
        await expect(run.outcome).rejects.toMatchObject({ code: -7 });
        expect(lines.sort()).toEqual(["child\n", "owner\n"]);
        expect(run.stats()).toMatchObject({
          activeTasks: 0,
          pendingContinuations: 0,
        });
      }
      await expect(
        program.run({ entryName: "exit_failure", grants: [grant.exit()] }),
      ).rejects.toThrow("release failed");
    });

    it("abandons attached work on host termination before joining pending children", async () => {
      const started = Promise.withResolvers<AbortSignal>();
      const run = program.runManaged({
        entryName: "end_waiting",
        grants: [
          grant.handler("database.query", async (control, id) => {
            if (id === 7) {
              started.resolve(control.signal);
              return new Promise(() => {});
            }
            await started.promise;
            return control.end(42);
          }),
        ],
      });
      await expect(run.outcome).resolves.toBe(42);
      expect((await started.promise).aborted).toBe(true);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 1,
        pendingContinuations: 0,
      });
    });

    it("keeps a returning or failing child cancellable through its join turn", async () => {
      for (const failed of [true, false]) {
        await expect(
          program.run({ entryName: "cancel_on_return", args: [failed] }),
        ).resolves.toBe(true);
      }
    });

    it("preserves the parent's chance to cancel a queued host reply after joining a local sibling", async () => {
      const pending = program.run({
        entryName: "cancel_after_sibling",
        grants: [
          grant.handler("database.query", async (control) => control.resume(1)),
        ],
      });
      await expect(pending).resolves.toBe(true);
    });

    it("fails the owner only for an unobserved attached child failure", async () => {
      await expect(program.run({ entryName: "observed" })).resolves.toBe(
        "child failed",
      );
      await expect(
        program.run({ entryName: "unobserved" }),
      ).rejects.toMatchObject({
        name: "VoydPanic",
        message: "child failed",
      });
      const reported: unknown[] = [];
      const detached = program.runManaged({
        entryName: "detached",
        onDetachedFailure: (error) => reported.push(error),
      });
      await expect(detached.outcome).resolves.toBe(42);
      expect(reported).toEqual(detached.detachedFailures);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toBeInstanceOf(VoydPanic);
    });

    it("counts a sibling as an observer only when await delivers the failure", async () => {
      const run = (cancel: boolean) => {
        const gate = Promise.withResolvers<void>();
        return program.run({
          entryName: "sibling_observer",
          args: [cancel],
          grants: [
            grant.handler("database.query", async (control) => {
              await gate.promise;
              return control.resume(0);
            }),
            grant.handler("database.lookup", (control) => {
              gate.resolve();
              return control.resume(0);
            }),
          ],
        });
      };
      await expect(run(false)).resolves.toBe(42);
      await expect(run(true)).rejects.toMatchObject({
        name: "VoydPanic",
        message: "child failed",
      });
    });

    it("cancels a blocked sibling while joining an unobserved failure", async () => {
      let signal: AbortSignal | undefined;
      const run = program.runManaged({
        entryName: "blocked_sibling",
        grants: [
          grant.handler("database.query", (control) => {
            signal = control.signal;
            return new Promise(() => {});
          }),
        ],
      });
      await expect(run.outcome).rejects.toMatchObject({
        name: "VoydPanic",
        message: "child failed",
      });
      expect(signal?.aborted).toBe(true);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 2,
        pendingContinuations: 0,
      });
    });

    it("drops a queued termination token when its child was cancelled before delivery", async () => {
      const response = Promise.withResolvers<unknown>();
      const seen: number[] = [];
      let end: () => unknown;
      const run = program.runManaged({
        entryName: "cancelled_response",
        grants: [
          grant.handler("database.query", (control, id) => {
            seen.push(id);
            end = () => control.end(7);
            return response.promise;
          }),
          grant.handler("database.lookup", (control, id) => {
            seen.push(id);
            if (id === 2) response.resolve(end());
            return control.resume(0);
          }),
        ],
      });
      await expect(run.outcome).resolves.toBe(42);
      expect(seen).toEqual([1, 2, 3]);
      expect(run.stats().pendingContinuations).toBe(0);
    });

    it("checks inherited resumable answer types only when requested by the child", async () => {
      const run = (resumable: boolean) =>
        program.run({ entryName: "inherited", args: [resumable] });
      await expect(run(false)).resolves.toBe(42);
      await expect(run(true)).rejects.toMatchObject({
        name: "VoydPanic",
        message: expect.stringMatching(
          /expects i32.*child returns String.*inside the child/,
        ),
        span: {
          start: source.indexOf(
            "Local::second(1)",
            source.indexOf("fn text_child"),
          ),
        },
      });
    });

    it("keeps child break and return local through an inherited resumable handler", async () => {
      const run = program.runManaged({ entryName: "isolated" });
      await expect(run.outcome).resolves.toBe(42);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 1,
        pendingContinuations: 0,
      });
    });

    it("shares the installed receiver guard until the cancelled writer unwinds", async () => {
      const started = Promise.withResolvers<EffectControl>();
      const waiting = Promise.withResolvers<unknown>();
      const calls: unknown[] = [];
      const run = program.runManaged({
        entryName: "installed_access",
        grants: [
          grant.handler("database.query", (control, n) => {
            calls.push(n);
            started.resolve(control);
            return waiting.promise;
          }),
          grant.handler("database.lookup", async (control) => {
            await started.promise;
            return control.tail(1);
          }),
        ],
      });
      await expect(run.outcome).resolves.toBe(42);
      const child = await started.promise;
      expect(calls).toEqual([41]);
      expect(child.signal.aborted).toBe(true);
      expect(() => child.resume(0)).toThrow(/no longer active/);
      waiting.resolve(0);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 2,
        pendingContinuations: 0,
      });
    });

    it("cancels an owner and child exactly once, ignoring late host completion", async () => {
      const started = Promise.withResolvers<EffectControl>();
      const response = Promise.withResolvers<number>();
      let requests = 0;
      const run = program.runManaged({
        entryName: "pending",
        grants: [
          grant.handler("database.query", async (control) => {
            requests++;
            started.resolve(control);
            return control.resume(await response.promise);
          }),
        ],
      });
      const control = await Promise.race([
        started.promise,
        run.outcome.then(() => {
          throw new Error("Expected a pending host request");
        }),
      ]);
      expect(run.stats().activeTasks).toBe(2);
      expect(run.stats().pendingContinuations).toBeGreaterThan(0);
      run.cancel("owner stopped");
      run.cancel("already stopped");
      await expect(run.outcome).rejects.toBeInstanceOf(CancelledRunError);
      expect(control.signal.aborted).toBe(true);
      expect(control.signal.reason).toBe("owner stopped");
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 1,
        pendingContinuations: 0,
      });
      response.resolve(7);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(requests).toBe(1);
      await expect(run.outcome).rejects.toMatchObject({
        reason: "owner stopped",
      });
    });

    it("shares a pending constant initializer across tasks and isolates independent instances", async () => {
      const run = () => program.run({ entryName: "constant_shared" });
      await expect(Promise.all([run(), run()])).resolves.toEqual([42, 42]);
    });

    it("schedules nested children without growing the JS call stack", async () => {
      const depth = 1024;
      const run = program.runManaged({
        entryName: "descendants",
        args: [depth],
      });
      await expect(run.outcome).resolves.toBe(42);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: depth,
        pendingContinuations: 0,
      });
    });

    it("unwinds a resumed exclusive call cancelled during the continuation body", async () => {
      const started = Promise.withResolvers<EffectControl>();
      const requests: number[] = [];
      const run = program.runManaged({
        entryName: "resume_waiting",
        grants: [
          grant.handler("database.query", (control, value) => {
            requests.push(value);
            started.resolve(control);
            return new Promise(() => {});
          }),
          grant.handler("database.lookup", (control, value) => {
            requests.push(value);
            return control.resume(value);
          }),
        ],
      });
      const control = await Promise.race([
        started.promise,
        run.outcome.then(() => {
          throw new Error("Expected a suspended continuation");
        }),
      ]);
      expect(run.stats().pendingContinuations).toBe(2);
      run.cancel("scope left");
      await expect(run.outcome).rejects.toBeInstanceOf(CancelledRunError);
      expect(control.signal.aborted).toBe(true);
      expect(() => control.resume(5)).toThrow(/continuation/);
      expect(requests).toEqual([3]);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 0,
        pendingContinuations: 0,
      });
    });

    it("schedules siblings and wakes only at the deadline without creating sleeper tasks", async () => {
      const clock = createDeterministicRuntime();
      const events: number[] = [];
      const run = program.runManaged({
        entryName: "timers",
        grants: [
          grant.time(clock),
          grant.handler("database.lookup", (control, value) => {
            events.push(value);
            return control.resume(value);
          }),
        ],
      });
      await clock.advanceTo(19);
      expect(clock.pendingTimerCount()).toBe(2);
      expect(events).toEqual([]);
      await clock.advanceTo(249);
      expect(events).toEqual([2]);
      expect(clock.pendingTimerCount()).toBe(1);
      await clock.advanceTo(250);
      await expect(run.outcome).resolves.toBe(3);
      expect(events).toEqual([2, 1]);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 1,
        pendingContinuations: 0,
      });
      expect(clock.pendingTimerCount()).toBe(0);
    });

    it("reports a cancelled child to its owner and removes the outstanding timer", async () => {
      const clock = createDeterministicRuntime();
      const run = program.runManaged({
        entryName: "cancel_child",
        grants: [grant.time(clock)],
      });
      await clock.runUntilIdle();
      await expect(run.outcome).resolves.toBe(1);
      expect(clock.pendingTimerCount()).toBe(0);
    });

    it("allows a child to cancel itself and rejects a self-await", async () => {
      const run = async (cancel: boolean) => {
        const clock = createDeterministicRuntime();
        const child = program.runManaged({
          entryName: "self_action",
          args: [cancel],
          grants: [grant.time(clock)],
        });
        await clock.runUntilIdle();
        return child.outcome;
      };
      await expect(run(true)).resolves.toBe("cancelled");
      await expect(run(false)).resolves.toBe("Task cannot wait on itself");
    });

    it("releases a shared update when the child panics, preserving prior writes", async () => {
      await expect(program.run({ entryName: "shared_panic" })).resolves.toBe(
        42,
      );
    });

    it("restores the child adapter context after a wait and unwinds a failed update", async () => {
      let childSignal: AbortSignal | undefined;
      let adapterSignal: AbortSignal | undefined;
      const adapter = defineVoydPackageAdapter(
        {
          packageName: "tests-math",
          abiVersion: 1,
          functions: program.external.functions,
        },
        {
          "tests:runtime/math@1": {
            triple() {
              adapterSignal = this.signal;
              throw new Error("adapter failed");
            },
            remote: async (n: number) => n,
          },
        },
      );
      const result = await program.run({
        entryName: "adapter_failure",
        grants: [
          grant.adapter(adapter),
          grant.handler("database.query", async (control, n) => {
            childSignal = control.signal;
            await Promise.resolve();
            return control.resume(n + 2);
          }),
        ],
      });
      expect(result).toBe(42);
      expect(childSignal).toBeDefined();
      expect(adapterSignal).toBe(childSignal);
    });

    it("rejects a locally handled suspension in a shared update", async () => {
      const result = await sdk.compile({ source: sharedUpdate, optimize });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      await expect(result.run({ entryName: "main" })).rejects.toMatchObject({
        name: "VoydPanic",
        message: expect.stringMatching(/suspend/),
      });
    });

    it("requires an explicit adapter and the external function's declared capabilities", async () => {
      const entryName = "via_adapter";
      const calls: string[] = [];
      const adapter = defineVoydPackageAdapter(
        {
          packageName: "tests-math",
          abiVersion: 1,
          functions: program.external.functions,
        },
        {
          "tests:runtime/math@1": {
            triple: (value: number) => {
              calls.push("triple");
              return value * 3;
            },
            remote: async (value: number) => {
              calls.push("remote");
              return value * 2;
            },
          },
        },
      );
      await expect(program.run({ entryName })).rejects.toBeInstanceOf(
        UnhandledCapabilityError,
      );
      expect(calls).toEqual([]);
      await expect(
        program.run({ entryName, grants: [grant.adapter(adapter)] }),
      ).rejects.toBeInstanceOf(UnhandledCapabilityError);
      expect(calls).not.toContain("remote");
      calls.length = 0;
      await expect(
        program.run({
          entryName,
          grants: [
            grant.adapter(adapter, { capabilities: ["voyd.tests.database"] }),
          ],
        }),
      ).resolves.toBe(42);
      expect(calls).toEqual(["triple", "remote"]);
    });

    it("checks sync and async adapter responses across realms", async () => {
      const run = (
        triple: (n: number) => unknown,
        remote: (n: number) => unknown,
      ) =>
        program.run({
          entryName: "via_adapter",
          grants: [
            grant.adapter(
              defineVoydPackageAdapter(
                {
                  packageName: "tests-math",
                  abiVersion: 1,
                  functions: program.external.functions,
                },
                { "tests:runtime/math@1": { triple, remote } },
              ),
              { capabilities: ["voyd.tests.database"] },
            ),
          ],
        });
      const local = (n: number) => n * 3;
      const foreign = runInNewContext("(async (n) => n * 2)");
      await expect(run(local, foreign)).resolves.toBe(42);
      await expect(run(foreign, local)).rejects.toThrow(
        /Synchronous external triple returned a promise/,
      );
      let called = false;
      await expect(
        run(local, () => ({
          [Symbol.toStringTag]: "Promise",
          then(resolve: (value: number) => void) {
            called = true;
            resolve(42);
          },
        })),
      ).rejects.toBeInstanceOf(VoydDataError);
      expect(called).toBe(false);
    });

    it("rejects split providers for a single interface before invoking either one", async () => {
      let called = false;
      const adapters = program.external.functions.map((fn) =>
        defineVoydPackageAdapter(
          { packageName: fn.functionName, abiVersion: 1, functions: [fn] },
          {
            [fn.interfaceId]: {
              [fn.functionName]: () => {
                called = true;
                return 1;
              },
            },
          },
        ),
      );
      await expect(
        program.run({
          entryName: "via_adapter",
          grants: [
            ...adapters.map((provider) =>
              grant.adapter(provider, {
                capabilities: ["voyd.tests.database"],
              }),
            ),
          ],
        }),
      ).rejects.toThrow(/exactly one granted adapter/);
      expect(called).toBe(false);
    });
  },
);
