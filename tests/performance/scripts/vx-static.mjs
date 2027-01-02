import { withPosts } from "./vx-posts.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createSdk } from "@voyd-lang/sdk";
import { runWasm, measureWasm } from "@voyd-lang/sdk/js-host";
import { staticFiles } from "../../../apps/cli/src/static-template.ts";
import { distribution } from "./vx-workload.mjs";

const { values } = parseArgs({
  options: {
    capture: { type: "string" },
    baseline: { type: "string" },
    native: { type: "boolean" },
    cold: { type: "boolean" },
    samples: { type: "string", default: "20" },
    output: { type: "string" },
  },
});
const count = Number(values.samples);
assert(Number.isSafeInteger(count) && count >= 1);
const capture = values.capture && resolve(values.capture);
const baseline = values.baseline && resolve(values.baseline);
assert(!(capture && baseline));
const root = resolve(import.meta.dirname, "../../..");
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const text = (path) => readFileSync(path, "utf8");
const cases = [0, 1, 2, -48, 1000, 10000];
const sdk = createSdk({ compilerCache: "none" });
const report = {
  revision,
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0].model,
  ram: totalmem(),
  os: platform() + " " + release(),
  samples: count,
  compile: {},
  fragments: [],
  sites: [],
};
if (capture) mkdirSync(capture);
if (baseline) report.baseline = JSON.parse(text(join(baseline, "build.json")));
const temp = mkdtempSync(join(tmpdir(), "vx-static-"));
try {
  const fixture = text(join(import.meta.dirname, "vx-static.voyd"));
  const programs = await prepare("render", { source: fixture });
  for (const size of cases) await fragment(programs, size);
  for (const pages of [3, 100, 1000]) await site(pages);
  report.peakRssKiB = process.resourceUsage().maxRSS;
  if (capture)
    writeFileSync(
      join(capture, "build.json"),
      JSON.stringify({ revision, compile: report.compile }),
    );
  const result = JSON.stringify(report, null, 2) + "\n";
  if (values.output) writeFileSync(values.output, result);
  console.log(result);
} finally {
  rmSync(temp, { recursive: true, force: true });
}

async function prepare(name, options) {
  const samples = [];
  let program;
  for (let i = 0; i < 4; i++) {
    const start = performance.now();
    program = await sdk.compile({ ...options, optimize: true });
    if (i) samples.push(performance.now() - start);
    assert(program.success, JSON.stringify(program.diagnostics));
  }
  report.compile[name] = {
    ms: distribution(samples),
    bytes: program.wasm.byteLength,
  };
  const path = join(capture || temp, name + ".wasm");
  writeFileSync(path, program.wasm);
  if (name === "render") {
    const measured = await sdk.compile({
      ...options,
      optimize: true,
      instrument: true,
    });
    assert(measured.success, JSON.stringify(measured.diagnostics));
    writeFileSync(path + ".instrumented", measured.wasm);
  }
  const files = [{ path, old: false }];
  if (baseline)
    files.unshift({ path: join(baseline, name + ".wasm"), old: true });
  return Promise.all(
    files.map(async (file) => {
      const bytes = readFileSync(file.path);
      const wasm = await WebAssembly.compile(bytes);
      return { ...file, wasm, samples: [] };
    }),
  );
}

async function alternate(programs, run, setup = () => {}) {
  for (let i = -3; i < count; i++) {
    for (const program of i % 2 ? programs.toReversed() : programs) {
      setup(program);
      const start = performance.now();
      const sample = await run(program);
      const ms = performance.now() - start;
      if (i >= 0) program.samples.push({ ...sample, ms });
    }
  }
}
function summarize(samples) {
  return Object.fromEntries(
    Object.keys(samples[0]).map((key) => [
      key,
      distribution(samples.map((sample) => sample[key])),
    ]),
  );
}
function stats({ samples }, bytes, pages = 1) {
  const timings = summarize(samples);
  // Compute throughput before rounding sub-millisecond timings for display.
  const seconds =
    samples.map((s) => s.ms).sort((a, b) => a - b)[
      Math.floor((samples.length - 1) / 2)
    ] / 1000;
  return {
    bytes,
    ...timings,
    perSecond: Math.round(pages / seconds),
    bytesPerSecond: Math.round(bytes / seconds),
  };
}
function digest(output) {
  return createHash("sha256").update(output).digest("hex");
}

async function fragment(programs, size) {
  const request = { entryName: "main", args: [size] };
  let expected;
  for (const program of programs) {
    program.samples = [];
    const start = performance.now();
    const html = await runWasm({
      ...request,
      wasm: program.wasm,
    });
    program.firstMs = performance.now() - start;
    expected ??= html;
    assert.equal(digest(html), digest(expected));
    const instrumented = program.path + ".instrumented";
    if (existsSync(instrumented)) {
      const { value, ...metrics } = await measureWasm({
        ...request,
        wasm: readFileSync(instrumented),
      });
      assert.equal(digest(value), digest(expected));
      program.metrics = metrics;
    }
  }
  if (values.cold) cold(programs, size, digest(expected));
  await alternate(programs, async ({ wasm }) => {
    await runWasm({ ...request, wasm });
    return {};
  });
  for (const program of programs) {
    const { old, firstMs, metrics, cold } = program;
    report.fragments.push({
      size,
      old,
      firstMs,
      metrics,
      cold,
      sha256: digest(expected),
      ...stats(program, Buffer.byteLength(expected)),
    });
  }
  if (values.native) {
    const runner = join(root, "native/target/release/examples/vx_static");
    const output = JSON.parse(
      execFileSync(
        runner,
        [String(size), String(count), ...programs.map((p) => p.path)],
        { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
      ),
    );
    for (const [
      i,
      { html, compileMs, firstMs, samples, heapBytes, instantiateMs },
    ] of output.entries()) {
      assert.equal(digest(html), digest(expected));
      report.fragments.at(i - programs.length).wasmtime = {
        compileMs,
        firstMs,
        heapBytes,
        instantiateMs: distribution(instantiateMs),
        ...stats(
          { samples: samples.map((ms) => ({ ms })) },
          Buffer.byteLength(html),
        ),
      };
    }
  }
}

function cold(programs, size, sha256) {
  const runner = join(import.meta.dirname, "vx-static-cold.mjs");
  for (const p of programs) p.startups = [];
  for (let i = 0; i < 5; i++) {
    for (const p of i % 2 ? programs.toReversed() : programs) {
      const args = [...process.execArgv, runner, p.path, String(size)];
      const { sha256: actual, ...sample } = JSON.parse(
        execFileSync(process.execPath, args, { encoding: "utf8" }),
      );
      assert.equal(actual, sha256);
      p.startups.push(sample);
    }
  }
  for (const p of programs) p.cold = summarize(p.startups);
}

function siteFiles(pages) {
  const files = {};
  for (const [path, source] of Object.entries(staticFiles)) {
    if (!path.endsWith(".voyd")) continue;
    files[path.slice(4)] = withPosts(source, pages);
  }
  return files;
}

async function site(pages) {
  const programs = await prepare("site-" + pages, { files: siteFiles(pages) });
  let reference;
  for (const program of programs) {
    const dir = mkdtempSync(join(temp, "journal-"));
    program.dir = dir;
    program.run = await generator(program.wasm);
    await inProject(program);
    const documents = readdirSync(join(dir, "dist"))
      .filter((name) => name.endsWith(".html"))
      .sort()
      .map((name) => [name, text(join(dir, "dist", name))]);
    assert.equal(documents.length, pages);
    program.bytes = documents.reduce(
      (sum, [, html]) => sum + Buffer.byteLength(html),
      0,
    );
    reference ??= documents;
    assert.deepEqual(documents, reference);
  }
  const clean = ({ dir }) =>
    rmSync(join(dir, "dist"), { recursive: true, force: true });
  await alternate(programs, inProject, clean);
  for (const program of programs) {
    const result = {
      pages,
      old: program.old,
      sha256: digest(JSON.stringify(reference)),
      ...stats(program, program.bytes, pages),
    };
    program.samples = [];
    await alternate([program], inProject);
    result.unchanged = stats(program, program.bytes, pages);
    report.sites.push(result);
  }
}

async function inProject({ dir, run }) {
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    return await run();
  } finally {
    process.chdir(cwd);
  }
}

// Use the actual CLI implementation, including its private worker and IPC.
async function generator(wasm) {
  const { filesystemGrants } =
    await import("../../../apps/cli/src/filesystem.ts");
  return async () => {
    const filesystem = filesystemGrants();
    const sample = {
      fsMs: 0,
      assetsMs: 0,
      readMs: 0,
      writeMs: 0,
      renameMs: 0,
      calls: 0,
      writtenBytes: 0,
      renderMs: 0,
    };
    let renderedFrom;
    const grants = [
      "read_dir",
      "create_dir",
      "read",
      "write",
      "rename",
      "remove_file",
    ].map((name) => {
      const op = filesystem.grant("voyd.std.fs." + name, [
        name === "read_dir"
          ? "public"
          : name === "create_dir"
            ? "dist"
            : "dist/*",
      ]);
      return {
        ...op,
        async handler(control, ...args) {
          const start = performance.now();
          if (name === "create_dir") sample.renderMs = start - renderedFrom;
          const result = await op.handler(control, ...args);
          const end = performance.now();
          if (name === "read_dir") {
            renderedFrom = end;
            sample.assetsMs = end - start;
          }
          sample.calls++;
          sample.fsMs += end - start;
          if (name === "read") sample.readMs += end - start;
          if (name === "write") {
            sample.writeMs += end - start;
            sample.writtenBytes += args[1].byteLength;
          }
          if (name === "rename") sample.renameMs += end - start;
          return result;
        },
      };
    });
    try {
      await runWasm({ wasm, entryName: "main", args: [], grants });
      return sample;
    } finally {
      filesystem.close();
    }
  };
}
