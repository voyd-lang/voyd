import { ABI_SECTION, Kind } from "@voyd-lang/lib/abi.js";
import { concat, customSection, utf8 } from "@voyd-lang/lib/wasm-sections.js";
import { describe, expect, it } from "vitest";
import { cloneModule, createArtifactReader } from "../artifact.js";
import {
  CancelledRunError,
  createDeterministicRuntime,
  readArtifact,
  RequestLifetime,
  VoydPanic,
  type Artifact,
} from "../index.js";
import { Invocation, Machine } from "../runtime/machine.js";
import {
  bindScalarCallback,
  prepareArrayWriter,
} from "../runtime/scalar-callback.js";
import { waitFor } from "../runtime/suspension.js";
import { taskPrimitives } from "../runtime/task-operations.js";
import { TaskGroup } from "../runtime/task.js";

describe("runtime scheduling", () => {
  it("drains equal deadlines in FIFO order and schedules nested sleeps relative to wakeup", async () => {
    const clock = createDeterministicRuntime({
      startMonotonicMs: 10,
      startSystemMs: 100,
    });
    const events: string[] = [];
    const first = clock.sleepMillis(5).then(async () => {
      events.push("first");
      await clock.sleepMillis(2);
      events.push("later");
    });
    const second = clock.sleepMillis(5).then(() => events.push("second"));
    await clock.advanceTo(17);
    await Promise.all([first, second]);
    expect(events).toEqual(["first", "second", "later"]);
    expect(clock.monotonicNowMillis()).toBe(17n);
    expect(clock.systemNowMillis()).toBe(107n);
    expect(clock.pendingTimerCount()).toBe(0);
    await expect(clock.advanceTo(16)).rejects.toThrow(/advance/);
  });

  it("removes cancelled timers, including an already cancelled request", async () => {
    const clock = createDeterministicRuntime();
    const controller = new AbortController();
    const sleep = () => clock.sleepMillis(50, controller.signal);
    const pending = sleep();
    expect(clock.pendingTimerCount()).toBe(1);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(CancelledRunError);
    await expect(sleep()).rejects.toBeInstanceOf(CancelledRunError);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("removes cancelled yields before a scheduler turn, even during a drain", async () => {
    const clock = createDeterministicRuntime();
    const controller = new AbortController();
    const calls: number[] = [];
    clock.scheduleTask(() => {
      calls.push(1);
      controller.abort();
    });
    clock.scheduleTask(() => calls.push(2), controller.signal);
    expect(clock.pendingTaskCount()).toBe(2);
    await clock.runUntilIdle();
    clock.scheduleTask(() => calls.push(3), controller.signal);
    expect(clock.pendingTaskCount()).toBe(0);
    expect(calls).toEqual([1]);
  });
});

describe("host isolation", () => {
  const module = (...texts: string[]) =>
    new WebAssembly.Module(
      concat([
        Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
        ...texts.map((text) => customSection(ABI_SECTION, utf8(text))),
      ]),
    );

  const artifact: Artifact = {
    strings: [""],
    sites: [],
    exports: {},
    functions: {},
    types: {},
    tests: [],
    instrument: false,
  };

  it.each(["owner", "server", "grant", "client"] as const)(
    "cancels blocked requests on %s without requiring access to a platform signal",
    async (source) => {
      const owner = new TaskGroup({});
      const server = new AbortController();
      const grant = new AbortController();
      const lifetime = new RequestLifetime(server.signal);
      const sibling = new RequestLifetime(server.signal);
      const blocked = Promise.withResolvers<void>();
      const result = owner.run((task) => {
        const ctx = new Invocation(new Machine(artifact), {
          task,
          grants: {},
          sync: false,
        });
        const suspend = (lifetime: RequestLifetime) =>
          ctx.withRequest(
            source === "grant" ? { signal: grant.signal } : {},
            (session) => waitFor(session, blocked.promise),
            lifetime,
          );
        const first = suspend(lifetime);
        const second = suspend(sibling);
        const cancelled =
          source === "client"
            ? { name: "CancelledRunError", reason: { name: "AbortError" } }
            : { name: "CancelledRunError", reason: source };
        const checks = Promise.all([
          expect(first).rejects.toMatchObject(cancelled),
          source === "client"
            ? expect(second).resolves.toBeUndefined()
            : expect(second).rejects.toMatchObject(cancelled),
        ]);
        if (source === "owner") owner.cancel(source);
        if (source === "server") server.abort(source);
        if (source === "grant") grant.abort(source);
        if (source === "client") {
          lifetime.close();
          lifetime.close();
          blocked.resolve();
        }
        return checks;
      });
      if (source === "owner")
        await expect(result).rejects.toMatchObject({
          name: "CancelledRunError",
          reason: source,
        });
      else await result;
    },
  );

  it("passes the exact scalar values checked before entering Wasm", () => {
    const controller = new AbortController();
    const captures = {};
    let calls = 0;
    const callback = bindScalarCallback({
      inputs: [
        { type: "i32", path: ["count"] },
        { type: "bool", path: ["include"] },
        { type: "f32", path: ["scale"] },
      ],
      results: [{ type: "i32", path: [] }],
      captures,
      signal: controller.signal,
      entry: (environment: unknown, count: number) => {
        expect(environment).toBe(captures);
        calls++;
        return count;
      },
      onTrap: (error) => error,
    });
    for (const args of [
      [1, 1],
      [2147483648, 1, 1],
      [1, 2, 1],
      [1, 0, Number.MAX_VALUE],
      [1, 1, NaN],
    ])
      expect(() => callback.invoke(args)).toThrow(TypeError);
    let reads = 0;
    const inputs = [0, 1, 0.5];
    Object.defineProperty(inputs, 0, { get: () => ++reads });
    Object.defineProperty(inputs, Symbol.iterator, {
      value: () => [42][Symbol.iterator](),
    });
    expect(callback.invoke(inputs)).toEqual([1]);
    expect(reads).toBe(1);
    Object.defineProperty(inputs, 1, {
      get() {
        controller.abort();
        return 0;
      },
    });
    expect(() => callback.invoke(inputs)).toThrow(CancelledRunError);
    expect(calls).toBe(1);
  });

  it("checks complete rows before writing each typed element to its own input vector", () => {
    const write = prepareArrayWriter(
      {
        path: ["body"],
        fields: [
          { type: "i32", path: ["key"] },
          { type: "bool", path: ["active"] },
        ],
      },
      (rows: number[][], index: number, ...values: number[]) => {
        rows[index] = values;
      },
      (size) => new Array(size),
    );
    const values = [1, 1, 2, 0];
    let reads = 0;
    Object.defineProperty(values, 0, { get: () => ++reads });
    const rows = write(values);
    expect(reads).toBe(1);
    expect(write([])).toEqual([]);
    expect(rows).toEqual([
      [1, 1],
      [2, 0],
    ]);
    const several = Array.from({ length: 9 }, (_, i) => [i, i % 2]);
    expect(write(several.flat())).toEqual(several);
    expect(() => write([1, 0, 2, 0, 3, 0, 4, 9])).toThrow(/row 3, field 1/);
    for (const malformed of [[1], [2, 1, 3, 2], [-2147483649, 0]])
      expect(() => write(malformed)).toThrow(TypeError);
  });

  it("rejects raw modules missing Voyd metadata", () => {
    const module = new WebAssembly.Module(
      Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
    );
    expect(() => readArtifact(module)).toThrow(/metadata/);
  });

  it("reuses immutable uploads only on the same compiler machine", async () => {
    let reads = 0;
    const machine = () =>
      new Machine(
        { ...artifact, strings: ["", "String", "Bytes"] },
        {
          $bytes: (n: number) => new Uint8Array(n),
          $storeByte: (a: Uint8Array, i: number, byte: number) => {
            a[i] = byte;
          },
          $text: (type: number, bytes: Uint8Array) => ({ type, bytes }),
          $kind: () => Kind.Text,
          $type: (value: { type: number }) => value.type,
          $byteLen: (value: { bytes: Uint8Array }) => {
            reads++;
            return value.bytes.length;
          },
          $byte: (value: { bytes: Uint8Array }, i: number) => value.bytes[i],
        },
      ).bridge;
    const first = machine();
    const source = "\ufeff" + "é🍏".repeat(120);
    const bytes = new Uint8Array(263).subarray(1, 260);
    const upload = (bridge = first, text = source, data = bytes) =>
      bridge.withCompilerInputs(async () => {
        const string = bridge.pack(text);
        const runtime = bridge.pack(data);
        expect(bridge.unpack(string)).toBe(text);
        const result = bridge.unpack(runtime) as Uint8Array;
        expect(result).toEqual(data);
        result.fill(42);
        return { string, runtime };
      });
    const sent = await upload();
    const repeat = await upload(first, source, bytes.slice());
    expect(repeat.string).toBe(sent.string);
    expect(repeat.runtime).toBe(sent.runtime);
    const other = await upload(machine());
    expect(other.string).not.toBe(sent.string);
    expect(other.runtime).not.toBe(sent.runtime);
    bytes[258] = 1;
    const changed = await upload(first, source + "!");
    expect(changed.string).not.toBe(sent.string);
    expect(changed.runtime).not.toBe(sent.runtime);
    bytes[0] = 2;
    expect((await upload()).runtime).not.toBe(changed.runtime);
    await first.withCompilerInputs(async () => {
      expect(first.unpack(first.pack(bytes))).toEqual(bytes);
      const sameLength = "!" + source.slice(1);
      expect(first.unpack(first.pack(sameLength))).toBe(sameLength);
      expect(first.unpack(sent.string)).toBe(source);
      expect(first.unpack(first.pack(source + "\ud800"))).toBe(
        source + "\ufffd",
      );
    });
    expect(first.pack(source)).not.toBe(sent.string);
    const path = (await upload(first, "🍏.voyd")).string;
    expect((await upload(first, "🍏.voyd")).string).toBe(path);
    expect((await upload(first, "🍎.voyd")).string).not.toBe(path);
    // A source from the guest library never passed through the uploader.
    const library = first.pack(source);
    const before = reads;
    for (let i = 0; i < 2; i++)
      await first.withCompilerInputs(async () => {
        expect(first.unpack(library)).toBe(source);
      });
    expect(reads - before).toBe(1);

    // Analysis reads must finish in the caller's turn. A failed request
    // must neither replace the last good batch nor leave uploads enabled.
    const query = () => first.withCompilerInputs(() => first.pack(source));
    const stable = query();
    expect(stable).not.toBeInstanceOf(Promise);
    const fail = () => {
      first.pack("partial");
      throw new Error("interrupted");
    };
    expect(() => first.withCompilerInputs(fail)).toThrow("interrupted");
    expect(first.pack(source)).not.toBe(stable);
    expect(query()).toBe(stable);
    await expect(
      first.withCompilerInputs(async () => {
        await Promise.resolve();
        expect(first.pack(source)).toBe(stable);
        fail();
      }),
    ).rejects.toThrow("interrupted");
    expect(first.pack(source)).not.toBe(stable);
    expect(query()).toBe(stable);
  });

  it("reuses only byte-identical, validated metadata within a compiler session", () => {
    const read = createArtifactReader();
    const text = JSON.stringify({ ...artifact, strings: ["", "x"] });
    const first = read(module(text));
    const second = module(text);
    expect(read(second)).toBe(first);
    expect(readArtifact(second)).toBe(first);
    const copy = cloneModule(second);
    if (!copy) throw new Error("Expected a cloneable module");
    expect(copy).not.toBe(second);
    expect(readArtifact(copy)).toBe(first);
    expect(Object.isFrozen(first.strings)).toBe(true);
    expect(createArtifactReader()(module(text))).not.toBe(first);
    expect(() => read(module(text, text))).toThrow(WebAssembly.LinkError);
    expect(read(module(text.replace('"x"', '"y"'))).strings).toEqual(["", "y"]);
    const padded = text.padEnd(Math.ceil(text.length / 4) * 4, " ");
    for (let bytes = 1; bytes <= 3; bytes++) {
      const prefix = padded + " ".repeat(bytes - 1);
      read(module(prefix + " "));
      expect(() => read(module(prefix + "!"))).toThrow(WebAssembly.LinkError);
    }
    for (const text of [
      "{",
      JSON.stringify({ ...artifact, strings: [] }),
      JSON.stringify({ ...artifact, sites: [{}] }),
    ]) {
      const malformed = module(text);
      expect(() => read(malformed)).toThrow(WebAssembly.LinkError);
      expect(() => readArtifact(malformed)).toThrow(WebAssembly.LinkError);
    }
    expect(readArtifact(module(JSON.stringify(artifact)))).toEqual(artifact);
  });

  it("reuses frozen metadata across moved sites and checks each fragment", () => {
    const read = createArtifactReader();
    const site = (start: number) => ({
      op: "ref_new",
      type: "i32",
      span: { file: "🍋.voyd", start, end: start + 1 },
      inputs: [],
      types: ["x".repeat(17_000)],
    });
    const large = (start: number) => ({
      instrument: false,
      strings: [""],
      sites: [site(1), site(start), site(31), site(63)],
      types: {},
      functions: {
        "$fn.0.first": { params: ["x".repeat(17_000)] },
        "$fn.1.moved": {
          span: { file: "🍋.voyd", start },
          result: "y".repeat(17_000),
        },
        "$fn.2.last": { params: [] },
      },
      exports: {},
      requirements: {},
      tests: [],
    });
    // The first read stays on the one-shot decoder. The first change
    // indexes the large section for subsequent edits in this session.
    read(module(JSON.stringify(large(8))));
    const before = read(module(JSON.stringify(large(9))));
    const after = read(module(JSON.stringify(large(10))));
    expect(after).toEqual(large(10));
    expect(after.sites[0]).toBe(before.sites[0]);
    expect(after.sites[1]).not.toBe(before.sites[1]);
    expect(after.sites[3]).toBe(before.sites[3]);
    expect(Object.isFrozen(after.sites)).toBe(true);
    expect(Object.isFrozen(after.sites[1]!.span)).toBe(true);
    expect(after.functions["$fn.0.first"]).toBe(
      before.functions["$fn.0.first"],
    );
    expect(after.functions["$fn.2.last"]).toBe(before.functions["$fn.2.last"]);
    expect(Object.isFrozen(after.functions)).toBe(true);
    expect(Object.isFrozen(after.functions["$fn.1.moved"]!.span)).toBe(true);

    const unusual = large(11);
    const signatures = JSON.stringify({
      ...unusual,
      functions: { ...unusual.functions, ["__proto__"]: { result: "i32" } },
    });
    const decoded = read(module(signatures));
    expect(decoded).toStrictEqual(JSON.parse(signatures));
    expect(Object.getPrototypeOf(decoded.functions)).toBe(Object.prototype);
    expect(() =>
      read(module(signatures.replace('},"$fn.1', '},,"$fn.1'))),
    ).toThrow(WebAssembly.LinkError);

    // A delimiter inside a nested array cannot establish a site boundary.
    const nested = {
      ...large(3),
      sites: [{ op: "nested", items: large(4).sites }],
    };
    expect(read(module(JSON.stringify(nested)))).toEqual(nested);
    const legacy = JSON.stringify({ ...large(12), requirements: undefined });
    expect(read(module(legacy))).toEqual(JSON.parse(legacy));
    const text = JSON.stringify(large(11));
    for (const bad of [
      text.replace('"start":11', '"start":'),
      text.replace('"start":11', '"start":011'),
      text.replace('},{"op":', '},,{"op":'),
      text.replace('"op":"ref_new"', '"op":null'),
      text.slice(0, -1) + ",}",
    ]) {
      expect(() => read(module(bad))).toThrow(WebAssembly.LinkError);
    }
    expect(read(module(text))).toEqual(large(11));
  });

  it("shares only complete, identical dispatch maps within a large artifact", () => {
    const name = "target".repeat(2048);
    const sites = Array.from({ length: 180 }, (_, i) => ({
      op: "dispatch",
      type: "i32",
      span: { file: "traits.voyd", start: i, end: i + 1 },
      inputs: [],
      targets: { Reader: i % 2 ? name : name + "2" },
    }));
    const text = JSON.stringify({
      instrument: false,
      strings: [""],
      sites,
      types: {},
      functions: {},
      exports: {},
      requirements: {},
      tests: [],
    });
    const read = createArtifactReader();
    const result = read(module(text));
    expect(result.sites).toEqual(sites);
    expect(result.sites[0]!.targets).toBe(result.sites[2]!.targets);
    expect(result.sites[0]!.targets).not.toBe(result.sites[1]!.targets);
    expect(Object.isFrozen(result.sites[0]!.targets)).toBe(true);
    expect(Object.isFrozen(result.sites[0])).toBe(true);
    const edit = text.replace('"start":0', '"start":7');
    expect(read(module(edit))).toEqual(JSON.parse(edit));
    const invalid = text.replace('"start":4', '"start":04');
    expect(() => read(module(invalid))).toThrow(WebAssembly.LinkError);
    expect(() => read(module(text.replace('"Reader":', '"Reader":,')))).toThrow(
      WebAssembly.LinkError,
    );
  });

  it("prevents a host extension from passing task handles between independent runs", async () => {
    const site = {
      op: "task_await",
      span: { file: "task.voyd", start: 1, end: 2 },
      inputs: [],
      type: "bool",
    };
    const first = new TaskGroup({});
    const second = new TaskGroup({});
    await first.run(async (task) => {
      const handle = task.child(() => 42);
      await second.run((other) => {
        const ctx = new Invocation(new Machine(artifact), {
          task: other,
          grants: {},
          sync: false,
        });
        for (const use of [
          taskPrimitives.task_cancel,
          taskPrimitives.task_await,
        ]) {
          const attempt = () => use(ctx, site, [handle]);
          expect(attempt).toThrow(VoydPanic);
          expect(attempt).toThrow(/another run/);
        }
      });
      expect(await handle.observe()).toEqual({ kind: "ok", value: 42 });
    });
  });
});
