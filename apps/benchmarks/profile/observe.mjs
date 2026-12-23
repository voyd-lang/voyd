// Preloaded only in the HTTP server child. Leave a final untimed-for-profiling
// batch for inspector callbacks and file I/O before the driver stops the child.
import { subscribe } from "node:diagnostics_channel";
import { writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { PerformanceObserver } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";

const options = new URL(import.meta.url).searchParams;
const kind = options.get("kind");
const skip = Number(options.get("skip"));
const size = Number(options.get("size"));
const save = (data) => writeFileSync(options.get("file"), JSON.stringify(data));
const end = skip + 4 * size;

if (kind === "counters") {
  const events = [];
  const observer = new PerformanceObserver((list) =>
    events.push(...list.getEntries()),
  );
  observer.observe({ entryTypes: ["gc"] });
  const batches = [];
  let started = 0,
    finished = 0,
    start;
  subscribe("http.server.request.start", () => {
    const index = started++;
    if (index >= skip && index < end && (index - skip) % size === 0)
      start = snapshot();
  });
  subscribe("http.server.response.finish", () => {
    const index = ++finished;
    if (index <= skip || index > end || (index - skip) % size !== 0) return;
    const stop = snapshot();
    batches.push({ start, stop });
    if (index === end)
      setImmediate(() => {
        events.push(...observer.takeRecords());
        save(
          batches.map(({ start, stop }) => {
            const gc = events.filter(
              (e) => e.startTime >= start.ms && e.startTime < stop.ms,
            );
            return {
              bytesPerRequest: (stop.bytes - start.bytes) / size,
              cpuUs: (stop.cpu - start.cpu) / size,
              threadUs: (stop.thread - start.thread) / size,
              elapsedMs: stop.ms - start.ms,
              gcCount: gc.length,
              gcMs: gc.reduce((sum, e) => sum + e.duration, 0),
              longestGcMs: Math.max(0, ...gc.map((e) => e.duration)),
            };
          }),
        );
        observer.disconnect();
      });
  });
} else {
  const session = new Session();
  session.connect();
  if (kind === "cpu") {
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 200 });
  }
  let count = 0;
  subscribe("http.server.response.finish", () => {
    count++;
    if (count === skip) {
      if (kind === "cpu") void session.post("Profiler.start");
      else
        void session.post("HeapProfiler.startSampling", {
          samplingInterval: 16384,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
    }
    if (count === end) {
      const method =
        kind === "cpu" ? "Profiler.stop" : "HeapProfiler.stopSampling";
      session.post(method).then(({ profile }) => {
        save(profile);
        session.disconnect();
      });
    }
  });
}

function snapshot() {
  const cpu = process.cpuUsage();
  const thread = process.threadCpuUsage();
  return {
    ms: performance.now(),
    bytes: getHeapStatistics().total_allocated_bytes,
    cpu: cpu.user + cpu.system,
    thread: thread.user + thread.system,
  };
}
