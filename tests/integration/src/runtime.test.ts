import { runInNewContext } from "node:vm";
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

pub fn descendants(depth: i32): task::TaskRuntime -> i32
  if depth == 0:
    return 42
  let child = task::spawn(() => descendants(depth - 1))
  child.await().match
    Ok { value }: value
    else: -1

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

fn gated_failure(): Database -> i32
  Database::query(1)
  failing_child()

pub fn sibling_observer(cancel: bool): (task::TaskRuntime, Database) -> i32
  let worker = task::spawn(() => gated_failure())
  let observer = task::spawn(() => worker.await())
  task::yield_now()
  if cancel:
    task::cancel(observer)
  Database::lookup(2)
  42

pub fn blocked_sibling(): (task::TaskRuntime, Database) -> i32
  task::spawn(() => Database::query(1))
  task::spawn(() => failing_child())
  42

pub fn cancelled_response(): (task::TaskRuntime, Database) -> i32
  let worker = task::spawn(() => Database::query(1))
  Database::lookup(2)
  if task::cancel(worker):
    Database::lookup(3)
  42

fn text_child(resumable: bool): Local -> String
  if resumable:
    Local::second(1)
  else:
    Local::first(1)
  "child"

pub fn inherited(resumable: bool): task::TaskRuntime -> i32
  try
    task::spawn(() => text_child(resumable))
    42
  Local::first(tail, id):
    tail(id)
  Local::second(resume, id):
    let result = resume(id)
    result + 1

fn scoped_child(): Local -> i32
  var n = 0
  while n < 2:
    try
      let step = Database::lookup(n)
      if step == 1:
        break
      n += 1
    Database::lookup(tail, id): tail(id)
    Database::query(resume, id): resume(id)
  try
    let result = Local::second(n + 39)
    if result > 0:
      return result
    0
  Database::lookup(tail, id): tail(id)
  Database::query(resume, id): resume(id)

pub fn isolated(): task::TaskRuntime -> i32
  try
    let child = task::spawn(() => scoped_child())
    child.await().match
      Ok { value }: value + 1
      Err: -1
      Cancelled: -2
  Local::first(tail, id):
    tail(id)
  Local::second(resume, id):
    let result = resume(id)
    result + 1

trait Count
  fn next(~self): Database -> i32

object Counter { n: i32 }
impl Count for Counter
  fn next(~self): Database -> i32
    self.n += 1
    if self.n == 41:
      Database::query(self.n)
    self.n

pub fn installed_access(): (task::TaskRuntime, Database) -> i32
  with Count = Counter { n: 40 }
    let waiting = task::spawn(() => Count::next())
    Database::lookup(1)
    let blocked = task::spawn(() => Count::next())
    assert(blocked.await() is Err)
    assert(task::cancel(waiting))
    assert(waiting.await() is Cancelled)
    Count::next()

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

type TaskSlot = Optional<task::Task<i32>>

fn use_own_handle(slot: Ref<TaskSlot>, cancel: bool): task::TaskRuntime -> i32
  task::yield_now()
  slot.get().match
    Some { value }:
      if cancel:
        task::cancel(value)
        return -1
      value.await()
      0
    None: -2

pub fn self_action(cancel: bool): task::TaskRuntime -> String
  let slot = Ref<TaskSlot>(None {})
  let child = task::spawn(() => use_own_handle(slot, cancel))
  slot.update() do(~handle):
    handle = Some { value: child }
  child.await().match
    Ok: "returned"
    Err { error }: error.message
    Cancelled: "cancelled"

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

fn update_after_wait(cell: Ref<i32>): Database -> i32
  let next = Database::query(cell.get())
  cell.update() do(~n):
    n = next
    n = triple(n)
  cell.get()

pub fn adapter_failure(): (task::TaskRuntime, Database) -> i32
  let cell = Ref(40)
  let child = task::spawn(() => update_after_wait(cell))
  child.await().match
    Err { error }:
      assert(error.message == "adapter failed")
      cell.get()
    else: -1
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

it.each([false, true])(
  "checks the capability IDs of independently compiled adapter signatures (optimize=%s)",
  async (optimize) => {
    const interfaceId = "tests:runtime/service@1";
    const compile = async (auth: string, row: string) => {
      const result = await sdk.compile({
        source: `
@effect(id: "${auth}")
pub trait Auth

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

    const calls: string[] = [];
    const adapter = defineVoydPackageAdapter(
      {
        abiVersion: 1,
        packageName: "tests-service",
        functions: published.external.functions,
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
    const run = (program: CompileSuccessResult, capabilities: string[]) =>
      program.run({
        entryName: "send",
        args: ["message"],
        adapters: [adapter],
        capabilities,
      });

    await expect(
      run(changed, ["tests.audit", "tests.allowed"]),
    ).rejects.toThrow(/Adapter contract mismatch/);
    await expect(
      run(changed, ["tests.restricted", "tests.allowed", "tests.audit"]),
    ).rejects.toThrow(/Adapter contract mismatch/);
    await expect(run(reordered, ["tests.audit"])).rejects.toMatchObject({
      name: "UnhandledCapabilityError",
      missingCapability: "tests.restricted",
    });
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

    it("awaits another realm's handler without treating tagged objects as promises", async () => {
      const run = (lookup: EffectHandler) =>
        program.run({
          entryName: "terminal",
          handlers: {
            "database.query": (control) => control.resume(41),
            "database.lookup": lookup,
          },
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

    it("counts a sibling as an observer only when await delivers the failure", async () => {
      const run = (cancel: boolean) => {
        const gate = Promise.withResolvers<void>();
        return program.run({
          entryName: "sibling_observer",
          args: [cancel],
          handlers: {
            "database.query": async (control) => {
              await gate.promise;
              return control.resume(0);
            },
            "database.lookup": (control) => {
              gate.resolve();
              return control.resume(0);
            },
          },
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
        handlers: {
          "database.query": (control) => {
            signal = control.signal;
            return new Promise(() => {});
          },
        },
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
        handlers: {
          "database.query": (control, id) => {
            seen.push(id);
            end = () => control.end(7);
            return response.promise;
          },
          "database.lookup": (control, id) => {
            seen.push(id);
            if (id === 2) response.resolve(end());
            return control.resume(0);
          },
        },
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
        handlers: {
          "database.query": (control, n) => {
            calls.push(n);
            started.resolve(control);
            return waiting.promise;
          },
          "database.lookup": async (control) => {
            await started.promise;
            return control.tail(1);
          },
        },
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

    it("allows a child to cancel itself and rejects a self-await", async () => {
      const run = async (cancel: boolean) => {
        const clock = createDeterministicRuntime();
        const child = program.runManaged({
          entryName: "self_action",
          args: [cancel],
          clock,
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
        adapters: [adapter],
        handlers: {
          "database.query": async (control, n) => {
            childSignal = control.signal;
            await Promise.resolve();
            return control.resume(n + 2);
          },
        },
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

    it("checks sync and async adapter responses across realms", async () => {
      const run = (
        triple: (n: number) => unknown,
        remote: (n: number) => unknown,
      ) =>
        program.run({
          entryName: "via_adapter",
          capabilities: ["voyd.tests.database"],
          adapters: [
            defineVoydPackageAdapter(
              {
                packageName: "tests-math",
                abiVersion: 1,
                functions: program.external.functions,
              },
              { "tests:runtime/math@1": { triple, remote } },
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
          adapters,
          capabilities: ["voyd.tests.database"],
        }),
      ).rejects.toThrow(/exactly one granted adapter/);
      expect(called).toBe(false);
    });
  },
);
