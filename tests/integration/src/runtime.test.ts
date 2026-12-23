import { beforeAll, describe, expect, it } from "vitest";
import {
  createSdk,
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

const meter = (side: string) => `
@effect(id: "voyd.tests.${side}")
pub trait Meter
  @operation(id: "meter.${side}")
  fn read(self, value: i32) -> i32
`;

// Compile the boundary fixture once per build mode. Each invocation below
// gets a fresh runtime. All observations are made through public SDK APIs.
const source = `
use std::task
use std::time
use std::async::types::Cancelled
use src::left::Meter as Left
use src::right::Meter as Right

@effect(id: "voyd.tests.database")
pub trait Database
  @operation(id: "database.lookup")
  fn lookup(self, id: i32) -> i32
  @operation(id: "database.query")
  resume fn query(self, id: i32) -> i32

@effect(id: "voyd.tests.format")
pub trait Format
  @operation(id: "format.int")
  fn show(self, value: i32) -> i32
  @operation(id: "format.text")
  fn show(self, value: String) -> i32

pub fn collect(): (Left, Right, Format) -> i32
  let a = Left::read(3)
  let b = Right::read(a)
  let c = Format::show(b)
  c + Format::show("ok")

trait Local
  fn first(self, id: i32) -> i32
  resume fn second(self, id: i32) -> i32

fn refresh(~n: i32): Local -> i32
  n += 1
  let amount = Local::first(n)
  n += amount
  let extra = Local::second(n)
  n += extra
  n

pub fn forwarded(): Database -> i32
  var n = 1
  let result =
    try
      refresh(~n)
    Local::first(tail, id):
      tail(Database::lookup(id))
    Local::second(resume, id):
      let value = resume(Database::query(id))
      value + 2
  n + result

pub fn abandon(): Database -> i32
  var n = 1
  let result =
    try
      refresh(~n)
    Local::first(tail, id):
      tail(Database::lookup(id))
    Local::second(resume, id):
      Database::query(id)
      -1
  n += 3
  n + result

pub fn terminal(): Database -> i32
  let value = Database::query(9)
  Database::lookup(value)

trait Seed
  resume fn initial(self) -> i32

let counter: Ref<i32> =
  try
    Ref(Seed::initial())
  Seed::initial(resume):
    resume(40)

fn bump() -> i32
  counter.update() do(~n):
    n += 1
  counter.get()

pub fn constant_shared(): task::TaskRuntime -> i32
  let first = task::spawn(() => bump())
  let second = task::spawn(() => bump())
  first.await()
  second.await()
  counter.get()

fn suspended(~n: i32): (Local, Database) -> i32
  n += Local::second(1)
  n += Database::query(n)
  n

pub fn resume_waiting(): Database -> i32
  var n = 2
  try
    suspended(~n)
  Local::first(tail, id):
    tail(id)
  Local::second(resume, id):
    let result = resume(id)
    Database::lookup(result)

pub fn end_waiting(): (task::TaskRuntime, Database) -> i32
  task::spawn(() => Database::query(7))
  task::yield_now()
  Database::query(9)

fn failing_child() -> i32
  panic("child failed")

pub fn observed(): task::TaskRuntime -> String
  let child = task::spawn(() => failing_child())
  child.await().match
    Ok: "ok"
    Err { error }: error.message
    Cancelled: "cancelled"

pub fn unobserved(): task::TaskRuntime -> i32
  task::spawn(() => failing_child())
  42

pub fn detached(): task::TaskRuntime -> i32
  task::detach(() => failing_child())
  42

pub fn pending(): (task::TaskRuntime, Database) -> i32
  let child = task::spawn(() => Database::query(7))
  child.await().match
    Ok { value }: value
    Err: -1
    Cancelled: -2

fn sleeper(): (time::Time, Database) -> i32
  time::sleep(250i64)
  Database::lookup(1)

pub fn timers(): (task::TaskRuntime, time::Time, Database) -> i32
  let child = task::spawn(() => sleeper())
  time::sleep(20i64)
  let first = Database::lookup(2)
  child.await().match
    Ok { value }: first + value
    Err: -1
    Cancelled: -2

pub fn cancel_child(): (task::TaskRuntime, time::Time, Database) -> i32
  let child = task::spawn(() => sleeper())
  task::yield_now()
  task::cancel(child)
  child.await().match
    Ok: 0
    Err: -1
    Cancelled: 1

fn interrupt(cell: Ref<i32>) -> i32
  cell.update() do(~n):
    n += 2
    assert(false, "interrupted")
  0

pub fn shared_panic(): task::TaskRuntime -> i32
  let cell = Ref(40)
  let child = task::spawn(() => interrupt(cell))
  child.await().match
    Ok: -1
    Err: cell.get()
    Cancelled: -2

@external(id: "tests:runtime/math@1")
pub fn triple(value: i32) -> i32

@external(id: "tests:runtime/math@1")
pub fn remote(value: i32): Database -> i32

let base_amount: i32 = triple(7)

pub fn via_adapter(): Database -> i32
  remote(base_amount)
`;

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

const sdk = createSdk();

describe.each([false, true])(
  "runtime across Wasm (optimize=%s)",
  (optimize) => {
    let program: CompileSuccessResult;
    beforeAll(async () => {
      const result = await sdk.compile({
        source,
        files: { left: meter("left"), right: meter("right") },
        optimize,
      });
      if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
      program = result;
    });

    it("distinguishes same-named modules and overloads, including source locations", async () => {
      const trace: unknown[] = [];
      const handler =
        (answer: number): EffectHandler =>
        (control, value) => {
          const { operation, span } = control;
          expect(span.file).toMatch(/main\.voyd$/);
          trace.push([
            operation.id,
            operation.effect,
            value,
            source.slice(span.start, span.end),
          ]);
          return control.tail(answer);
        };
      const handlers = {
        "meter.left": handler(5),
        "meter.right": handler(8),
        "format.int": handler(13),
        "format.text": handler(21),
      };
      expect(await program.run({ entryName: "collect", handlers })).toBe(34);
      expect(trace).toEqual([
        ["meter.left", "voyd.tests.left", 3, "Left::read(3)"],
        ["meter.right", "voyd.tests.right", 5, "Right::read(a)"],
        ["format.int", "voyd.tests.format", 8, "Format::show(b)"],
        ["format.text", "voyd.tests.format", "ok", 'Format::show("ok")'],
      ]);
      await expect(
        program.run({
          entryName: "collect",
          handlersByLabelSuffix: { read: handler(0) },
        }),
      ).rejects.toThrow(/ambiguous/i);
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
          handlers: {
            "database.lookup": handler(10),
            "database.query": handler(8),
          },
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
          handlers: { "database.query": (control) => control.resume("bad") },
        }),
      ).rejects.toBeInstanceOf(VoydDataError);
    });

    it("ends a computation once and rejects stale response tokens in another run", async () => {
      let saved: unknown;
      const run = (handler: EffectHandler) =>
        program.run({
          entryName: "terminal",
          handlers: { "database.query": handler },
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

    it("abandons attached work on host termination before joining pending children", async () => {
      const started = Promise.withResolvers<AbortSignal>();
      const run = program.runManaged({
        entryName: "end_waiting",
        handlers: {
          "database.query": async (control, id) => {
            if (id === 7) {
              started.resolve(control.signal);
              return new Promise(() => {});
            }
            await started.promise;
            return control.end(42);
          },
        },
      });
      await expect(run.outcome).resolves.toBe(42);
      expect((await started.promise).aborted).toBe(true);
      expect(run.stats()).toEqual({
        activeTasks: 0,
        spawnedTasks: 1,
        pendingContinuations: 0,
      });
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

    it("cancels an owner and child exactly once, ignoring late host completion", async () => {
      const started = Promise.withResolvers<EffectControl>();
      const response = Promise.withResolvers<number>();
      let requests = 0;
      const run = program.runManaged({
        entryName: "pending",
        handlers: {
          "database.query": async (control) => {
            requests++;
            started.resolve(control);
            return control.resume(await response.promise);
          },
        },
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

    it("unwinds a resumed exclusive call cancelled during the continuation body", async () => {
      const started = Promise.withResolvers<EffectControl>();
      const requests: number[] = [];
      const run = program.runManaged({
        entryName: "resume_waiting",
        handlers: {
          "database.query": (control, value) => {
            requests.push(value);
            started.resolve(control);
            return new Promise(() => {});
          },
          "database.lookup": (control, value) => {
            requests.push(value);
            return control.resume(value);
          },
        },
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
        clock,
        handlers: {
          "database.lookup": (control, value) => {
            events.push(value);
            return control.resume(value);
          },
        },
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
      const run = program.runManaged({ entryName: "cancel_child", clock });
      await clock.runUntilIdle();
      await expect(run.outcome).resolves.toBe(1);
      expect(clock.pendingTimerCount()).toBe(0);
    });

    it("releases a shared update when the child panics, preserving prior writes", async () => {
      await expect(program.run({ entryName: "shared_panic" })).resolves.toBe(
        42,
      );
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
        program.run({ entryName, adapters: [adapter] }),
      ).rejects.toBeInstanceOf(UnhandledCapabilityError);
      expect(calls).not.toContain("remote");
      calls.length = 0;
      await expect(
        program.run({
          entryName,
          adapters: [adapter],
          capabilities: ["voyd.tests.database"],
        }),
      ).resolves.toBe(42);
      expect(calls).toEqual(["triple", "remote"]);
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
          adapters,
          capabilities: ["voyd.tests.database"],
        }),
      ).rejects.toThrow(/exactly one granted adapter/);
      expect(called).toBe(false);
    });
  },
);
