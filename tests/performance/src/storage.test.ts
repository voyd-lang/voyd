import { writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSdk,
  type CompileSuccessResult,
  type Metrics,
} from "@voyd-lang/sdk";

const sdk = createSdk();
const sizes = [128, 8192];
const workloads = [false, true].flatMap((snapshot) =>
  [false, true].map((chain) => ({
    snapshot,
    chain,
    name: (chain ? "chain" : "plain") + (snapshot ? "_snapshot" : "_unique"),
  })),
);

const counts: (Metrics & {
  optimize: boolean;
  entryName: string;
  n: number;
  value: number;
})[] = [];
const timings: {
  entryName: string;
  n: number;
  samplesMs: number[];
  medianMs: number;
}[] = [];

describe.each([false, true])("Wasm counters (optimize=%s)", (optimize) => {
  let program: CompileSuccessResult;
  beforeAll(async () => {
    program = await build({
      source: workloadsSource(),
      optimize,
      instrument: true,
    });
  });

  const measure = async (entryName: string, n: number) => {
    const result = await program.measure({ entryName, args: [n] });
    note({ entryName, n, optimize, result });
    return result;
  };

  it.each(["count", "via_witness", "via_callback"])(
    "bounds live frames over a thousandfold increase in tail depth via %s",
    async (entryName) => {
      const small = await measure(entryName, 1024);
      const large = await measure(entryName, 1_000_000);
      expect(small.value).toBe(1024);
      expect(large.value).toBe(1_000_000);
      expect(small.peakLiveFrames).toBeGreaterThan(0);
      expect(large.peakLiveFrames).toBeGreaterThan(0);
      expect(large.peakLiveFrames).toBeLessThanOrEqual(
        small.peakLiveFrames + 1,
      );
    },
  );

  it("distinguishes non-tail recursion from tail-frame reuse", async () => {
    const shallow = await measure("nested", 8);
    const deep = await measure("nested", 64);
    expect(shallow.value).toBe(8);
    expect(deep.value).toBe(64);
    expect(deep.peakLiveFrames).toBeGreaterThan(shallow.peakLiveFrames);
    expect(deep.peakLiveFrames).toBeGreaterThanOrEqual(65);
  });

  it("retains suspended callers in the live count during a handler", async () => {
    const probe = await build({
      source: suspended,
      optimize,
      instrument: true,
    });
    const n = 24;
    const entryName = "suspended";
    const result = await probe.measure({ entryName, args: [n] });
    note({ entryName, n, optimize, result });
    expect(result.value).toBe(2 * n);
    // Both descents are live while computing the argument to resume.
    expect(result.peakLiveFrames).toBeGreaterThanOrEqual(2 * (n + 1));
  });

  it("reserves distinct keys across load-factor boundaries without rehashing", async () => {
    for (const n of [0, 6, 7, 12, 13, 4096]) {
      const result = await measure("reserved", n);
      expect(result.value).toBe(n);
      expect(result.growthEvents).toBe(0);
      expect(result.copiedEntries).toBe(0);
      expect(result.fullTableCopies).toBe(0);
    }
  });

  it("keeps replacement storage constant for separate and chained writes", async () => {
    for (const snapshot of [false, true]) {
      const selected = workloads.filter((work) => work.snapshot === snapshot);
      let reference: Omit<Metrics, "peakLiveFrames"> | undefined;
      for (const { name } of selected) {
        for (const n of sizes) {
          const { value, peakLiveFrames, ...storage } = await measure(name, n);
          expect(value).toBe(checksum(n));
          expect(peakLiveFrames).toBeGreaterThan(0);
          expect(storage.fullTableCopies).toBe(snapshot ? 1 : 0);
          expect(storage.growthEvents).toBeGreaterThan(0);
          expect(storage.copiedEntries).toBeGreaterThan(0);
          expect(storage.peakLiveBytes).toBeGreaterThan(0);
          expect(storage.allocatedBytes).toBeGreaterThanOrEqual(
            storage.peakLiveBytes,
          );
          reference ??= storage;
          expect(storage).toEqual(reference);
        }
      }
    }
  });

  it("counts both independent detachments with the original still observed", async () => {
    const n = 128;
    const unique = await measure("plain_unique", n);
    const result = await measure("forks", n);
    expect(result.value).toBe(7 + n + (n + 1) + (n + 2) + (n + 3));
    expect(result.fullTableCopies).toBe(2);
    expect(result.copiedEntries - unique.copiedEntries).toBe(2 * 128);
    expect(result.growthEvents).toBe(unique.growthEvents);
    expect(result.allocatedBytes).toBeGreaterThan(unique.allocatedBytes);
    expect(result.peakLiveBytes).toBeGreaterThan(unique.peakLiveBytes);
  });

  it.each(["array_row", "dict_row", "new_row", "fold_array", "fold_range"])(
    "bounds nested table copying during %s",
    async (entryName) => {
      for (const n of [128, 2048]) {
        const result = await measure(entryName, n);
        expect(result.value).toBe(n);
        // A shared seed can detach once. Subsequent copying is geometric
        // growth, never a copy of the whole prefix on each edit.
        expect(result.fullTableCopies).toBeLessThanOrEqual(1);
        expect(result.copiedEntries).toBeLessThan(2 * n);
        expect(result.allocatedBytes).toBeLessThan(64 * n);
      }
    },
  );

  it("keeps eager projections, misses and rejected duplicates from detaching tables", async () => {
    const result = await measure("observe", 2048);
    expect(result.value).toBe(2048);
    expect(result.fullTableCopies).toBe(0);
    const original = await measure("plain_unique", 2048);
    expect(result.allocatedBytes).toBe(original.allocatedBytes);
  });

  it("reuses cleared storage and counts only the survivors of a shrink", async () => {
    const original = await measure("plain_unique", 128);
    const cleared = await measure("refill", 128);
    expect(cleared.value).toBe(128);
    expect(cleared.allocatedBytes).toBe(original.allocatedBytes);
    expect(cleared.growthEvents).toBe(original.growthEvents);

    const compacted = await measure("shrink", 8);
    expect(compacted.value).toBe(8);
    expect(compacted.fullTableCopies).toBe(0);
    expect(compacted.copiedEntries - original.copiedEntries).toBe(8);
    expect(compacted.growthEvents).toBe(original.growthEvents);
    expect(compacted.allocatedBytes).toBeGreaterThan(original.allocatedBytes);
  });
});

it("compares warm release runs without instrumentation or timing thresholds", async () => {
  const program = await build({
    source: workloadsSource(),
    optimize: true,
    instrument: false,
  });
  const warmups = 2;
  const samples = 7;
  const n = 8192;
  const rows = workloads.map(({ name }) => ({
    entryName: name,
    samplesMs: [] as number[],
  }));
  for (let round = 0; round < warmups + samples; round++) {
    // Alternate the order so one variant is not always first or last.
    for (const { entryName, samplesMs } of round % 2
      ? rows.toReversed()
      : rows) {
      const start = performance.now();
      const result = await program.run({ entryName, args: [n] });
      const elapsed = performance.now() - start;
      expect(result).toBe(checksum(n));
      if (round >= warmups) samplesMs.push(elapsed);
    }
  }
  for (const row of rows) {
    const sorted = row.samplesMs.toSorted((a, b) => a - b);
    timings.push({ ...row, n, medianMs: sorted[Math.floor(samples / 2)]! });
  }
});

afterAll(async () => {
  console.table(counts);
  console.table(
    timings.map(({ entryName, n, medianMs }) => ({ entryName, n, medianMs })),
  );
  const path = process.env.VOYD_STORAGE_REPORT;
  if (!path) return;
  const host = {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
  };
  await writeFile(
    path,
    JSON.stringify({ host, counts, timings }, null, 2) + "\n",
  );
});

function note({
  entryName,
  n,
  optimize,
  result,
}: {
  entryName: string;
  n: number;
  optimize: boolean;
  result: Metrics & { value: unknown };
}) {
  if (typeof result.value !== "number")
    throw new Error("Expected numeric measurement");
  const { value, ...metrics } = result;
  for (const count of Object.values(metrics)) {
    expect(Number.isSafeInteger(count) && count >= 0).toBe(true);
  }
  counts.push({ optimize, entryName, n, value, ...metrics });
}

async function build(request: {
  source: string;
  instrument: boolean;
  optimize: boolean;
}) {
  const result = await sdk.compile(request);
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

const checksum = (n: number) => 7 + 2 * (n - 1);
const nested = `
pub fn nested(n: i32) -> i32
  if n == 0:
    0
  else:
    nested(n - 1) + 1
`;

const suspended =
  nested +
  `
trait Pause
  resume fn leaf(self) -> i32

fn descend(n: i32): Pause -> i32
  if n == 0:
    Pause::leaf()
  else:
    descend(n - 1) + 1

pub fn suspended(n: i32) -> i32
  try
    descend(n)
  Pause::leaf(resume):
    resume(nested(n))
`;

function workloadsSource() {
  const seed = `var d = Dict<i32, i32>()
  for key in 0..128:
    d.set(key, key)`;
  const replacements = workloads.map(
    ({ snapshot, chain, name }) => `
pub fn ${name}(n: i32) -> i32
  ${seed}
  ${snapshot ? "let saved = d" : "let initial = d[7] ?? -1"}
  for i in 0..n:
    ${chain ? "d.set(7, i).set(9, i)" : "d.set(7, i)\n    d.set(9, i)"}
  let prior = ${snapshot ? "saved[7] ?? -1" : "initial"}
  prior + (d[7] ?? -1) + (d[9] ?? -1)
`,
  );
  return (
    nested +
    `
fn walk(n: i32, acc: i32) -> i32
  if n == 0:
    acc
  else:
    walk(n - 1, acc + 1)

pub fn count(n: i32) -> i32
  walk(n, 0)

// The return path goes through a dynamic witness and an ordinary call.
trait Step
  fn advance(self, n: i32) -> i32

obj Counter { total: i32 }

impl Step for Counter
  fn advance(self, n: i32) -> i32
    if n == 0:
      self.total
    else:
      dispatch(Counter { total: self.total + 1 }, n - 1)

fn dispatch(step: Step, n: i32) -> i32
  step.advance(n)

pub fn via_witness(n: i32) -> i32
  dispatch(Counter { total: 0 }, n)

fn apply_next(n: i32, total: i32) -> i32
  if n == 0:
    total
  else:
    let next = (left: i32) => apply_next(left, total + 1)
    next(n - 1)

pub fn via_callback(n: i32) -> i32
  apply_next(n, 0)

pub fn reserved(n: i32) -> i32
  var values = Dict<i32, i32>(capacity: n)
  for i in 0..n:
    values[i] = i
  values.len()

pub fn array_row(n: i32) -> i32
  var rows = [Dict<i32, i32>()]
  for i in 0..n:
    rows.update(0) do(~row):
      row[i] = i
  rows.at(0).len()

pub fn dict_row(n: i32) -> i32
  var rows = Dict<i32, Dict<i32, i32>>().set(0, Dict<i32, i32>())
  for i in 0..n:
    rows.update(0) do(~row):
      row[i] = i
  rows[0]?.len() ?? -1

pub fn new_row(n: i32) -> i32
  var rows = Dict<i32, Dict<i32, i32>>()
  for i in 0..n:
    rows.update_or_insert(0, default: () => Dict<i32, i32>()) do(~row):
      row[i] = i
  rows[0]?.len() ?? -1

pub fn fold_array(n: i32) -> i32
  let input = (0..n).collect()
  let row = input.reduce_into(Dict<i32, i32>()) do(~acc, i):
    acc[i] = i
  row.len()

pub fn fold_range(n: i32) -> i32
  let row = (0..n).reduce_into(Dict<i32, i32>()) do(~acc, i):
    acc[i] = i
  row.len()

pub fn observe(n: i32) -> i32
  ${seed}
  var total = 0
  for i in 0..n:
    total += d.keys().len() + d.values().len()
    d[0] = i
  let saved = d
  assert(not d.try_insert(0, 0))
  assert(not d.try_insert_with(0, () => panic("duplicate")))
  assert(not d.update(-1, (~value) => value = 0))
  assert(d == saved)
  total / 256

pub fn refill(n: i32) -> i32
  ${seed}
  d.clear()
  for i in 0..n:
    d.try_insert_with(i, () => i)
  d.len()

pub fn shrink(n: i32) -> i32
  ${seed}
  for i in n..128:
    d.remove(i)
  d.compact()
  d.compact()
  d.len()

pub fn forks(n: i32) -> i32
  ${seed}
  var left = d
  var right = d
  left.set(7, n).set(9, n + 1)
  right.set(7, n + 2).set(9, n + 3)
  (d[7] ?? -1) + (left[7] ?? -1) + (left[9] ?? -1) +
    (right[7] ?? -1) + (right[9] ?? -1)
` +
    replacements.join("\n")
  );
}
